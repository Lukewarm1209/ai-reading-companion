"""Antigravity CLI discovery, model routing, persistent stream-json worker, and RPC helpers."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import Any

from backend.config import subprocess_hidden_kwargs


def find_agy_bin() -> str:
    """Locate the Antigravity CLI executable across Windows, macOS, and Linux."""
    found = shutil.which("agy")
    if found and os.path.isfile(found):
        return found

    candidates: list[Path] = []
    if sys.platform == "win32":
        local_app = os.environ.get("LOCALAPPDATA", "")
        if local_app:
            candidates.append(Path(local_app) / "agy" / "bin" / "agy.exe")
        candidates.append(Path.home() / ".local" / "bin" / "agy.exe")
    else:
        candidates.extend(
            [
                Path.home() / ".local" / "bin" / "agy",
                Path("/opt/homebrew/bin/agy"),
                Path("/usr/local/bin/agy"),
            ]
        )

    for cand in candidates:
        if cand.is_file():
            return str(cand)
    return ""


def is_conversation_service_available() -> bool:
    """Return True when running inside an authenticated Antigravity IDE session."""
    return bool(
        os.environ.get("ANTIGRAVITY_LS_ADDRESS")
        and os.environ.get("ANTIGRAVITY_CSRF_TOKEN")
    )


def resolve_agy_cli_model(model_name: str) -> str:
    """Map UI model aliases to concrete Antigravity CLI model identifiers."""
    cleaned = (model_name or "").strip()
    lower = cleaned.lower()
    if not lower or lower == "flash":
        return "gemini-helium-medium"
    if lower == "flash_lite":
        return "gemini-helium-low"
    if lower == "pro":
        return "gemini-4-neon-high"
    return cleaned


def resolve_agy_cli_model_for_task(model_name: str, task_type: str, fast_mode: bool = True) -> str:
    """Select an appropriate reasoning tier for latency-sensitive vs analytical tasks."""
    resolved = resolve_agy_cli_model(model_name)
    if task_type in ("lookup_word", "rate_difficulty", "scan_toc"):
        return re.sub(r"-(xhigh|high|medium)$", "-low", resolved)
    if fast_mode and task_type in ("parse_pdf_text", "parse_text"):
        return re.sub(r"-(xhigh|high|medium)$", "-low", resolved)
    if fast_mode and task_type == "parse_pdf":
        return re.sub(r"-(xhigh|high)$", "-medium", resolved)
    return resolved


def invoke_conversation_service(method_name: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Call local Antigravity ConversationService RPC bypassing HTTP proxies."""
    addr = os.environ.get("ANTIGRAVITY_LS_ADDRESS", "")
    token = os.environ.get("ANTIGRAVITY_CSRF_TOKEN", "")
    url = f"http://{addr}/product.v1.ConversationService/{method_name}"
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Connect-Protocol-Version": "1",
            "x-antigravity-csrf-token": token,
        },
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=30) as resp:
            txt = resp.read().decode("utf-8", errors="replace").strip()
            return json.loads(txt) if txt else {}
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace") or str(exc)
        raise RuntimeError(f"Antigravity ConversationService.{method_name} failed: {detail}") from exc
    except Exception as exc:
        raise RuntimeError(f"Antigravity ConversationService.{method_name} failed: {exc}") from exc


def read_conversation_reply(conv_id: str) -> str:
    """Read the latest PLANNER_RESPONSE text from a local Antigravity transcript log."""
    logs_dir = (
        Path.home() / ".gemini" / "antigravity" / "brain" / conv_id / ".system_generated" / "logs"
    )
    full_path = logs_dir / "transcript_full.jsonl"
    compact_path = logs_dir / "transcript.jsonl"
    target = full_path if full_path.is_file() else (compact_path if compact_path.is_file() else None)
    if not target:
        return ""
    try:
        for line in reversed(target.read_text(encoding="utf-8", errors="replace").splitlines()):
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
                if obj.get("type") == "PLANNER_RESPONSE":
                    content = str(obj.get("content") or "").strip()
                    if content:
                        return content
            except Exception:
                continue
    except Exception:
        pass
    return ""


class AgyStreamWorker:
    """Persistent warm Antigravity CLI stream-json worker eliminating per-call cold starts."""

    def __init__(self, agy_path: str, cli_model: str, root_dir: Path, on_dispose: Any = None) -> None:
        self.id = uuid.uuid4().hex[:8]
        self.model = cli_model
        self.busy = False
        self.turns_used = 0
        self.last_used_mono = time.monotonic()
        self.lock = threading.Lock()
        self.active_job: dict[str, Any] | None = None
        self.stderr_tail = ""
        self._disposed = False
        self._on_dispose = on_dispose

        self.proc = subprocess.Popen(
            [
                agy_path,
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--model",
                cli_model,
                "--disable-slash-commands",
                "--print-timeout",
                "180s",
            ],
            cwd=str(root_dir),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
            **subprocess_hidden_kwargs(),
        )
        threading.Thread(target=self._stdout_loop, daemon=True).start()
        threading.Thread(target=self._stderr_loop, daemon=True).start()

    def _stderr_loop(self) -> None:
        try:
            while self.proc.stderr:
                chunk = self.proc.stderr.read(4096)
                if not chunk:
                    break
                txt = chunk.decode("utf-8", errors="replace")
                with self.lock:
                    self.stderr_tail = (self.stderr_tail + txt)[-800:]
        except Exception:
            pass

    def _stdout_loop(self) -> None:
        try:
            if not self.proc.stdout:
                return
            for raw_line in iter(self.proc.stdout.readline, b""):
                line = raw_line.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                try:
                    ev = json.loads(line)
                except Exception:
                    continue
                ev_type = ev.get("event")
                with self.lock:
                    job = self.active_job
                    if not job:
                        continue
                    if ev_type == "step_update":
                        su = ev.get("step_update") or {}
                        if su.get("step_type") == "agent_response" and su.get("text_delta"):
                            job["partialParts"].append(str(su["text_delta"]))
                    elif ev_type == "result":
                        ro = ev.get("result") or {}
                        job["resultStatus"] = str(ro.get("status") or "")
                        job["reply"] = str(ro.get("response") or "")
                        job["cliError"] = str(ro.get("error") or "")
                        job["turnDone"] = True
        except Exception:
            pass
        finally:
            with self.lock:
                if self.active_job:
                    self.active_job["eof"] = True

    def is_alive(self) -> bool:
        """Return True while the backing agy process is still running."""
        return self.proc is not None and self.proc.poll() is None

    def send_prompt(self, prompt_text: str, job_dict: dict[str, Any]) -> None:
        """Send an NDJSON user message to the running worker stdin."""
        ndjson = (
            json.dumps({"event": "user", "message": {"content": prompt_text}}, ensure_ascii=False)
            + "\n"
        ).encode("utf-8")
        with self.lock:
            self.active_job = job_dict
        assert self.proc.stdin is not None
        self.proc.stdin.write(ndjson)
        self.proc.stdin.flush()

    def dispose(self) -> None:
        """Terminate the backing agy subprocess, close pipe handles, and notify the owning pool."""
        with self.lock:
            if self._disposed:
                return
            self._disposed = True
            self.active_job = None
        try:
            if self.proc and self.proc.stdin:
                self.proc.stdin.close()
        except Exception:
            pass
        try:
            if self.proc and self.proc.poll() is None:
                self.proc.kill()
        except Exception:
            pass
        try:
            if self.proc:
                self.proc.wait(timeout=1.5)
        except Exception:
            pass
        for pipe in (
            getattr(self.proc, "stdout", None),
            getattr(self.proc, "stderr", None),
        ):
            try:
                if pipe:
                    pipe.close()
            except Exception:
                pass
        if callable(self._on_dispose):
            self._on_dispose(self)
