"""
UKU-APP V2.0 Local Python GPU AI Sidecar Server.

Exposes:
  - GET  /api/ai/health
  - POST /api/ai/transcribe
  - GET  /api/ai/jobs/{job_id}
  - GET  /api/ai/jobs/{job_id}/result
  - GET  /api/ai/jobs/{job_id}/stems/{stem}

Runs as a FastAPI/Uvicorn ASGI app when `fastapi` is installed, and also provides
a zero-dependency stdlib `ThreadingHTTPServer` fallback for testing or minimal setups.
"""

from __future__ import annotations

import atexit
import json
import re
import shutil
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from pipeline import probe_capabilities, run_transcription_pipeline

try:
    from fastapi import UploadFile  # type: ignore
except ImportError:
    UploadFile = Any  # type: ignore[misc, assignment]

LOCALHOST_ORIGIN_RE = re.compile(r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$")


@dataclass
class JobRecord:
    job_id: str
    work_dir: Path
    status: str = "queued"  # queued | running | done | error
    stage: str = "uploading"
    percent: int = 0
    message: str = "任务已排队"
    error: str | None = None
    result: dict[str, Any] | None = None
    stems: dict[str, Path] = field(default_factory=dict)
    finished_at: float | None = None


class TranscriptionJobManager:
    def __init__(
        self,
        max_age_sec: float = 1800.0,
        max_retained_jobs: int = 16,
    ) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[str, JobRecord] = {}
        self._max_age_sec = max_age_sec
        self._max_retained_jobs = max_retained_jobs
        atexit.register(self.cleanup_all)

    def _prune_finished_jobs(self) -> None:
        now = time.time()
        to_remove: list[JobRecord] = []
        with self._lock:
            finished = [
                rec
                for rec in self._jobs.values()
                if rec.status in ("done", "error") and rec.finished_at is not None
            ]
            # Remove jobs older than max_age_sec
            remaining: list[JobRecord] = []
            for rec in finished:
                if now - (rec.finished_at or 0.0) > self._max_age_sec:
                    self._jobs.pop(rec.job_id, None)
                    to_remove.append(rec)
                else:
                    remaining.append(rec)
            # Enforce max_retained_jobs cap (prune oldest finished first)
            if len(remaining) > self._max_retained_jobs:
                remaining.sort(key=lambda r: r.finished_at or 0.0)
                excess = remaining[: len(remaining) - self._max_retained_jobs]
                for rec in excess:
                    self._jobs.pop(rec.job_id, None)
                    to_remove.append(rec)

        for rec in to_remove:
            if rec.work_dir.exists():
                shutil.rmtree(rec.work_dir, ignore_errors=True)

    def submit(
        self,
        audio_bytes: bytes,
        filename: str = "upload.wav",
        *,
        title: str = "",
        artist: str = "",
        play_style: str = "strum",
        separate_stems: bool = True,
        align_lyrics: bool = False,
        language: str | None = None,
    ) -> str:
        self._prune_finished_jobs()
        job_id = f"job-{uuid.uuid4().hex[:12]}"
        work_dir = Path(tempfile.mkdtemp(prefix=f"ukuplay-ai-{job_id}-"))
        safe_ext = Path(filename).suffix.lower() or ".wav"
        input_path = work_dir / f"input{safe_ext}"
        input_path.write_bytes(audio_bytes)

        rec = JobRecord(job_id=job_id, work_dir=work_dir)
        with self._lock:
            self._jobs[job_id] = rec

        def worker() -> None:
            def on_progress(stage: str, percent: int, message: str) -> None:
                with self._lock:
                    rec.stage = stage
                    rec.percent = percent
                    rec.message = message

            try:
                with self._lock:
                    rec.status = "running"
                song, stems = run_transcription_pipeline(
                    input_path,
                    work_dir,
                    title=title or Path(filename).stem,
                    artist=artist or "Local AI Sidecar",
                    play_style=play_style,
                    separate_stems=separate_stems,
                    align_lyrics=align_lyrics,
                    language=language,
                    on_progress=on_progress,
                )
                with self._lock:
                    rec.result = song
                    rec.stems = stems
                    rec.status = "done"
                    rec.stage = "done"
                    rec.percent = 100
                    rec.message = "识谱完成"
                    rec.finished_at = time.time()
            except Exception as exc:
                with self._lock:
                    rec.status = "error"
                    rec.stage = "error"
                    rec.error = str(exc)
                    rec.message = f"识谱失败: {exc}"
                    rec.finished_at = time.time()

        t = threading.Thread(target=worker, daemon=True)
        t.start()
        return job_id

    def get_status(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec:
                return None
            return {
                "jobId": rec.job_id,
                "status": rec.status,
                "stage": rec.stage,
                "percent": rec.percent,
                "message": rec.message,
                "error": rec.error,
                "availableStems": sorted(rec.stems.keys()),
            }

    def get_result(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec or rec.status != "done":
                return None
            return rec.result

    def get_stem_path(self, job_id: str, stem: str) -> Path | None:
        with self._lock:
            rec = self._jobs.get(job_id)
            if not rec or rec.status != "done":
                return None
            p = rec.stems.get(stem)
            return p if (p and p.is_file()) else None

    def cleanup_job(self, job_id: str) -> None:
        with self._lock:
            rec = self._jobs.pop(job_id, None)
        if rec and rec.work_dir.exists():
            shutil.rmtree(rec.work_dir, ignore_errors=True)

    def cleanup_all(self) -> None:
        with self._lock:
            ids = list(self._jobs.keys())
        for jid in ids:
            self.cleanup_job(jid)


DEFAULT_MANAGER = TranscriptionJobManager()


def create_fastapi_app(manager: TranscriptionJobManager | None = None) -> Any:
    """Create FastAPI ASGI application (requires `fastapi`)."""
    from fastapi import FastAPI, File, Form, HTTPException  # type: ignore
    from fastapi.middleware.cors import CORSMiddleware  # type: ignore
    from fastapi.responses import FileResponse  # type: ignore

    mgr = manager or DEFAULT_MANAGER
    api = FastAPI(title="UkuPlay Local GPU AI Sidecar", version="2.0.0")
    api.add_middleware(
        CORSMiddleware,
        allow_origins=[],
        allow_origin_regex=LOCALHOST_ORIGIN_RE.pattern,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @api.get("/api/ai/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", **probe_capabilities()}

    @api.post("/api/ai/transcribe")
    async def transcribe(
        file: UploadFile = File(...),
        title: str = Form(""),
        artist: str = Form(""),
        playStyle: str = Form("strum"),
        separateStems: str = Form("true"),
        alignLyrics: str = Form("false"),
        language: str = Form(""),
    ) -> dict[str, str]:
        data = await file.read()
        if not data:
            raise HTTPException(status_code=400, detail="Empty audio upload")
        job_id = mgr.submit(
            data,
            filename=file.filename or "upload.wav",
            title=title,
            artist=artist,
            play_style=playStyle if playStyle in ("strum", "fingerstyle") else "strum",
            separate_stems=separateStems.lower() in ("true", "1", "yes"),
            align_lyrics=alignLyrics.lower() in ("true", "1", "yes"),
            language=language or None,
        )
        return {"jobId": job_id}

    @api.get("/api/ai/jobs/{job_id}")
    def job_status(job_id: str) -> dict[str, Any]:
        st = mgr.get_status(job_id)
        if st is None:
            raise HTTPException(status_code=404, detail="Job not found")
        return st

    @api.get("/api/ai/jobs/{job_id}/result")
    def job_result(job_id: str) -> dict[str, Any]:
        res = mgr.get_result(job_id)
        if res is None:
            raise HTTPException(status_code=404, detail="Job result not ready or not found")
        return res

    @api.get("/api/ai/jobs/{job_id}/stems/{stem}")
    def job_stem(job_id: str, stem: str) -> Any:
        stem_path = mgr.get_stem_path(job_id, stem)
        if stem_path is None:
            raise HTTPException(status_code=404, detail="Stem not found")
        return FileResponse(path=str(stem_path), media_type="audio/wav", filename=f"{stem}.wav")

    return api


def _parse_multipart_simple(content_type: str, body: bytes) -> tuple[dict[str, str], tuple[str, bytes] | None]:
    """Minimal stdlib multipart/form-data parser for zero-dependency HTTP fallback."""
    m = re.search(r"boundary=([^\s;]+)", content_type)
    if not m:
        return {}, ("upload.wav", body)
    boundary = m.group(1).strip('"').encode("utf-8")
    delim = b"--" + boundary
    fields: dict[str, str] = {}
    file_part: tuple[str, bytes] | None = None

    for part in body.split(delim)[1:]:
        if part.startswith(b"--"):
            break
        if part.startswith(b"\r\n"):
            part = part[2:]
        if b"\r\n\r\n" not in part:
            continue
        header_raw, payload = part.split(b"\r\n\r\n", 1)
        if payload.endswith(b"\r\n"):
            payload = payload[:-2]
        header_text = header_raw.decode("utf-8", errors="replace")
        name_m = re.search(r'name="([^"]+)"', header_text)
        fname_m = re.search(r'filename="([^"]*)"', header_text)
        if not name_m:
            continue
        name = name_m.group(1)
        if fname_m is not None:
            file_part = (fname_m.group(1) or "upload.wav", payload)
        else:
            fields[name] = payload.decode("utf-8", errors="replace")
    return fields, file_part


def create_stdlib_server(
    host: str = "127.0.0.1",
    port: int = 8787,
    manager: TranscriptionJobManager | None = None,
) -> ThreadingHTTPServer:
    """Zero-dependency HTTP server exposing the exact `/api/ai/*` contract."""
    mgr = manager or DEFAULT_MANAGER

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send_cors_headers(self) -> None:
            origin = self.headers.get("Origin", "")
            if origin and LOCALHOST_ORIGIN_RE.match(origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")

        def _send_json(self, code: int, payload: Any) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self._send_cors_headers()
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_OPTIONS(self) -> None:  # noqa: N802
            self.send_response(HTTPStatus.NO_CONTENT)
            self._send_cors_headers()
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "*")
            self.end_headers()

        def do_GET(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            if path == "/api/ai/health":
                self._send_json(200, {"status": "ok", **probe_capabilities()})
                return
            m_stem = re.fullmatch(r"/api/ai/jobs/([^/]+)/stems/([^/]+)", path)
            if m_stem:
                p = mgr.get_stem_path(m_stem.group(1), m_stem.group(2))
                if p is None:
                    self._send_json(404, {"detail": "Stem not found"})
                    return
                data = p.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self._send_cors_headers()
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            m_res = re.fullmatch(r"/api/ai/jobs/([^/]+)/result", path)
            if m_res:
                res = mgr.get_result(m_res.group(1))
                if res is None:
                    self._send_json(404, {"detail": "Job result not ready"})
                    return
                self._send_json(200, res)
                return
            m_job = re.fullmatch(r"/api/ai/jobs/([^/]+)", path)
            if m_job:
                st = mgr.get_status(m_job.group(1))
                if st is None:
                    self._send_json(404, {"detail": "Job not found"})
                    return
                self._send_json(200, st)
                return
            self._send_json(404, {"detail": "Not found"})

        def do_POST(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            if path != "/api/ai/transcribe":
                self._send_json(404, {"detail": "Not found"})
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length) if length > 0 else b""
            ctype = self.headers.get("Content-Type", "")
            fields, file_part = _parse_multipart_simple(ctype, body)
            if not file_part or not file_part[1]:
                self._send_json(400, {"detail": "Empty audio upload"})
                return
            fname, data = file_part
            job_id = mgr.submit(
                data,
                filename=fname,
                title=fields.get("title", ""),
                artist=fields.get("artist", ""),
                play_style=fields.get("playStyle", "strum"),
                separate_stems=fields.get("separateStems", "true").lower() in ("true", "1", "yes"),
                align_lyrics=fields.get("alignLyrics", "false").lower() in ("true", "1", "yes"),
                language=fields.get("language") or None,
            )
            self._send_json(200, {"jobId": job_id})

    return ThreadingHTTPServer((host, port), Handler)


try:
    app = create_fastapi_app()
except ImportError:
    app = None


if __name__ == "__main__":
    if app is not None:
        import uvicorn  # type: ignore

        uvicorn.run(app, host="127.0.0.1", port=8787)
    else:
        srv = create_stdlib_server("127.0.0.1", 8787)
        print("UkuPlay AI Sidecar (stdlib fallback) listening on http://127.0.0.1:8787")
        srv.serve_forever()
