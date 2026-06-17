import { useState, useRef, useCallback } from "react";
import { Upload, Film, Download, Loader2, Play, ChevronDown } from "lucide-react";
import "./App.css";

const API = "http://localhost:5001";

const FONTS = [
  { label: "Arial", value: "Arial" },
  { label: "Georgia", value: "Georgia" },
  { label: "Impact", value: "Impact" },
  { label: "Roboto", value: "Roboto" },
  { label: "Open Sans", value: "Open Sans" },
  { label: "Playfair Display", value: "Playfair Display" },
  { label: "Montserrat", value: "Montserrat" },
];

type Segment = { id: number; start: number; end: number; text: string };
type Phase = "idle" | "uploading" | "transcribing" | "editing" | "rendering" | "done";

function fmt(s: number) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = (s % 60).toFixed(1);
  return h
    ? `${h}:${String(m).padStart(2, "0")}:${sec.padStart(4, "0")}`
    : `${m}:${sec.padStart(4, "0")}`;
}

export default function App() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [jobId, setJobId] = useState("");
  const [videoUrl, setVideoUrl] = useState("");
  const [segments, setSegments] = useState<Segment[]>([]);
  const [font, setFont] = useState(FONTS[0].value);
  const [detectedLang, setDetectedLang] = useState("");
  const [downloadUrl, setDownloadUrl] = useState("");
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const handleFile = useCallback(async (file: File) => {
    if (!file.type.startsWith("video/")) {
      setError("Please upload a video file.");
      return;
    }
    setError("");
    setDownloadUrl("");
    setSegments([]);
    setVideoUrl(URL.createObjectURL(file));
    setPhase("uploading");

    const fd = new FormData();
    fd.append("video", file);
    let job_id: string;
    try {
      const up = await fetch(`${API}/upload`, { method: "POST", body: fd });
      if (!up.ok) { setError("Upload failed"); setPhase("idle"); return; }
      ({ job_id } = await up.json());
    } catch (err: any) {
      setError(`Upload error: ${err.message ?? err}`);
      setPhase("idle");
      return;
    }
    setJobId(job_id);
    setPhase("transcribing");

    let tr: Response;
    try {
      tr = await fetch(`${API}/transcribe/${job_id}`, { method: "POST" });
    } catch (err: any) {
      setError(`Transcription error: ${err.message ?? err}`);
      setPhase("idle");
      return;
    }
    if (!tr.ok) { setError("Transcription failed"); setPhase("idle"); return; }
    const { segments: segs, detected_language } = await tr.json();
    setSegments(segs);
    setDetectedLang(detected_language);
    setPhase("editing");
  }, []);

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  };

  const compile = async () => {
    setPhase("rendering");
    setError("");
    try {
      const res = await fetch(`${API}/render`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job_id: jobId, segments, font }),
      });
      const d = await res.json();
      if (!res.ok) {
        setError(d.error || "Render failed");
        setPhase("editing");
        return;
      }
      setDownloadUrl(`${API}${d.output}`);
      setPhase("done");
    } catch (err: any) {
      setError(`Network error: ${err.message ?? err}. Make sure the backend is running on port 5001.`);
      setPhase("editing");
    }
  };

  const updateSegment = (id: number, text: string) =>
    setSegments((prev) => prev.map((s) => (s.id === id ? { ...s, text } : s)));

  const seekTo = (t: number) => {
    if (videoRef.current) videoRef.current.currentTime = t;
  };

  const busy = phase === "uploading" || phase === "transcribing" || phase === "rendering";

  return (
    <div className="app">
      <header className="header">
        <Film size={26} />
        <span>CaptionCraft</span>
      </header>

      <main className="main">
        {/* ── Left panel ── */}
        <section className="panel left-panel">
          <div
            className={`dropzone${dragOver ? " drag-over" : ""}${videoUrl ? " has-video" : ""}`}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => !videoUrl && fileRef.current?.click()}
          >
            {videoUrl ? (
              <video ref={videoRef} src={videoUrl} controls className="video-preview" />
            ) : (
              <div className="drop-prompt">
                <Upload size={44} />
                <p>Drag &amp; drop a video here</p>
                <p className="sub">or click to browse</p>
                <p className="sub muted">Arabic &amp; English supported · captions output in English</p>
              </div>
            )}
          </div>

          <input
            ref={fileRef}
            type="file"
            accept="video/*"
            style={{ display: "none" }}
            onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])}
          />

          {videoUrl && phase === "idle" && (
            <button className="btn-secondary" onClick={() => fileRef.current?.click()}>
              <Upload size={16} /> Change video
            </button>
          )}

          {/* Font selector */}
          {(phase === "editing" || phase === "done") && (
            <div className="font-selector">
              <label>Caption font</label>
              <div className="select-wrap">
                <select value={font} onChange={(e) => setFont(e.target.value)} style={{ fontFamily: font }}>
                  {FONTS.map((f) => (
                    <option key={f.value} value={f.value} style={{ fontFamily: f.value }}>
                      {f.label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={16} className="select-icon" />
              </div>
              <span className="font-preview" style={{ fontFamily: font }}>
                The quick brown fox jumps
              </span>
            </div>
          )}

          {phase === "editing" && (
            <button className="btn-primary compile-btn" onClick={compile}>
              <Film size={18} /> Compile Video
            </button>
          )}

          {phase === "done" && (
            <div className="done-actions">
              <a href={downloadUrl} className="btn-primary" download="captioned_video.mp4">
                <Download size={18} /> Download Video
              </a>
              <button className="btn-secondary" onClick={() => { setPhase("editing"); setDownloadUrl(""); }}>
                Edit more
              </button>
            </div>
          )}
        </section>

        {/* ── Right panel — captions editor ── */}
        <section className="panel right-panel">
          {busy && (
            <div className="status-box">
              <Loader2 size={36} className="spin" />
              <p>
                {phase === "uploading" && "Uploading video…"}
                {phase === "transcribing" && "Transcribing & translating to English…"}
                {phase === "rendering" && "Burning captions onto video…"}
              </p>
            </div>
          )}

          {error && <div className="error-box">{error}</div>}

          {(phase === "editing" || phase === "done") && (
            <>
              <div className="caption-header">
                <h2>Captions</h2>
                {detectedLang && (
                  <span className="lang-badge">
                    Detected: {detectedLang.toUpperCase()} → EN
                  </span>
                )}
                <span className="seg-count">{segments.length} segments</span>
              </div>

              <div className="segments-list">
                {segments.map((seg) => (
                  <div key={seg.id} className="segment-row">
                    <div className="seg-times">
                      <button className="time-badge" onClick={() => seekTo(seg.start)} title="Jump to this moment in the video">
                        <Play size={9} /> {fmt(seg.start)}
                      </button>
                      <span className="time-arrow">→</span>
                      <span className="time-end">{fmt(seg.end)}</span>
                    </div>
                    <textarea
                      className="seg-text"
                      value={seg.text}
                      rows={2}
                      onChange={(e) => updateSegment(seg.id, e.target.value)}
                    />
                  </div>
                ))}
              </div>
            </>
          )}

          {phase === "idle" && !error && (
            <div className="empty-state">
              <Film size={60} className="empty-icon" />
              <p>Upload a video to get started</p>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
