import os
import uuid
import subprocess
from pathlib import Path
from flask import Flask, request, jsonify, send_file
from flask_cors import CORS
import whisper

app = Flask(__name__)
CORS(app)

UPLOAD_DIR = Path(__file__).parent / "uploads"
OUTPUT_DIR = Path(__file__).parent / "outputs"
UPLOAD_DIR.mkdir(exist_ok=True)
OUTPUT_DIR.mkdir(exist_ok=True)

FFMPEG = "/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg"

# macOS system font paths for the fonts we offer in the UI
FONT_PATHS = {
    "Arial":            "/System/Library/Fonts/Helvetica.ttc",
    "Georgia":          "/System/Library/Fonts/Supplemental/Georgia.ttf",
    "Impact":           "/System/Library/Fonts/Supplemental/Impact.ttf",
    "Roboto":           "/System/Library/Fonts/Supplemental/Roboto-Regular.ttf",
    "Open Sans":        "/System/Library/Fonts/Supplemental/OpenSans-Regular.ttf",
    "Playfair Display": "/System/Library/Fonts/Supplemental/PlayfairDisplay-Regular.ttf",
    "Montserrat":       "/System/Library/Fonts/Supplemental/Montserrat-Regular.ttf",
}
# Safe fallback that is always present on macOS
DEFAULT_FONT = "/System/Library/Fonts/Helvetica.ttc"

model = None

def get_model():
    global model
    if model is None:
        model = whisper.load_model("medium")
    return model


@app.route("/upload", methods=["POST"])
def upload_video():
    if "video" not in request.files:
        return jsonify({"error": "No video file"}), 400

    file = request.files["video"]
    job_id = str(uuid.uuid4())
    ext = Path(file.filename).suffix or ".mp4"
    video_path = UPLOAD_DIR / f"{job_id}{ext}"
    file.save(str(video_path))
    return jsonify({"job_id": job_id, "filename": file.filename})


@app.route("/transcribe/<job_id>", methods=["POST"])
def transcribe(job_id):
    matches = list(UPLOAD_DIR.glob(f"{job_id}.*"))
    if not matches:
        return jsonify({"error": "Job not found"}), 404

    video_path = matches[0]
    try:
        m = get_model()
        result = m.transcribe(str(video_path), task="translate", language=None)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

    segments = [
        {
            "id": seg["id"],
            "start": round(seg["start"], 3),
            "end":   round(seg["end"],   3),
            "text":  seg["text"].strip(),
        }
        for seg in result["segments"]
    ]
    return jsonify({"segments": segments, "detected_language": result.get("language", "unknown")})


@app.route("/render", methods=["POST"])
def render():
    data      = request.json
    job_id    = data.get("job_id")
    segments  = data.get("segments", [])
    font_name = data.get("font", "Arial")

    matches = list(UPLOAD_DIR.glob(f"{job_id}.*"))
    if not matches:
        return jsonify({"error": "Job not found"}), 404

    video_path = matches[0]
    out_path   = OUTPUT_DIR / f"{job_id}_captioned.mp4"

    # Write ASS subtitle file to a simple fixed path (no UUID in filter arg)
    ass_path = OUTPUT_DIR / "sub.ass"
    ass_path.write_text(_build_ass(segments, font_name), encoding="utf-8")

    # Use ffmpeg-full's libass-backed 'ass' filter for crisp styled captions.
    # Pass the absolute path using the explicit 'filename' key — required in
    # ffmpeg 8.x to avoid the filter-option parser misreading the path.
    ass_abs = str(ass_path).replace("\\", "/").replace(":", "\\:")
    vf = f"ass=filename='{ass_abs}'"

    cmd = [
        FFMPEG,
        "-nostdin",                      # never read from stdin — prevents hangs in web context
        "-y",
        "-i", str(video_path),
        "-map", "0:v:0",                 # skip embedded MJPEG thumbnail
        "-map", "0:a:0",
        "-vf", vf,
        "-c:v", "h264_videotoolbox",     # macOS GPU encoder
        "-b:v", "4M",
        "-allow_sw", "1",
        "-c:a", "copy",
        str(out_path),
    ]

    try:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.DEVNULL,    # explicitly close stdin
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        _, stderr = proc.communicate(timeout=300)  # 5-min hard timeout
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.communicate()
        return jsonify({"error": "Render timed out after 5 minutes"}), 500
    except Exception as e:
        return jsonify({"error": str(e)}), 500

    if proc.returncode != 0:
        return jsonify({"error": stderr.decode(errors="replace")[-3000:]}), 500

    return jsonify({"output": f"/download/{job_id}"})


@app.route("/download/<job_id>")
def download(job_id):
    out_path = OUTPUT_DIR / f"{job_id}_captioned.mp4"
    if not out_path.exists():
        return jsonify({"error": "File not found"}), 404
    return send_file(str(out_path), as_attachment=True, download_name="captioned_video.mp4")


# ── helpers ──────────────────────────────────────────────────────────────────

def _ts(seconds: float) -> str:
    """Convert seconds to ASS timestamp H:MM:SS.cc"""
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = seconds % 60
    return f"{h}:{m:02d}:{s:05.2f}"


def _build_ass(segments: list, font_name: str) -> str:
    """Build an ASS subtitle file for libass rendering."""
    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
Collisions: Normal

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,{font_name},52,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,2.5,1.5,2,80,80,50,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    lines = [header]
    for seg in segments:
        text = seg["text"].replace("\n", "\\N").replace("{", "{{").replace("}", "}}")
        lines.append(f"Dialogue: 0,{_ts(seg['start'])},{_ts(seg['end'])},Default,,0,0,0,,{text}")
    return "\n".join(lines)


def _esc(text: str) -> str:
    """Escape text for ffmpeg drawtext: backslash, colon, single-quote, newlines."""
    text = text.replace("\\", "\\\\")
    text = text.replace("'",  "’")   # curly apostrophe — avoids shell quoting hell
    text = text.replace(":",  "\\:")
    text = text.replace(",",  "\\,")
    text = text.replace("[",  "\\[").replace("]", "\\]")
    text = text.replace("\n", " ")
    return text


def _build_drawtext(segments: list, font_file: str) -> str:
    """
    Build an ffmpeg -vf filter string that overlays each caption segment
    using the drawtext filter (built-in, no libass required).
    """
    parts = []
    for seg in segments:
        if not seg["text"].strip():
            continue
        text = _esc(seg["text"].strip())
        start = seg["start"]
        end   = seg["end"]

        part = (
            f"drawtext="
            f"fontfile='{font_file}'"
            f":text='{text}'"
            f":x=(w-text_w)/2"
            f":y=h-text_h-60"
            f":fontsize=36"
            f":fontcolor=white"
            f":box=1"
            f":boxcolor=black@0.55"
            f":boxborderw=10"
            f":line_spacing=4"
            f":enable='between(t\\,{start}\\,{end})'"
        )
        parts.append(part)

    # If nothing to render, pass a null video filter
    return ",".join(parts) if parts else "null"


if __name__ == "__main__":
    app.run(port=5001, debug=True, threaded=True)
