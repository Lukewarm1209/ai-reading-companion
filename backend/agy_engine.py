"""Antigravity AI job orchestrator: auth cache, warm worker pool, polling, and cancellation."""

from __future__ import annotations

import datetime
import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from backend.agy_prompts import PromptBuildError, build_antigravity_prompt
from backend.agy_worker import (
    AgyStreamWorker,
    find_agy_bin,
    invoke_conversation_service,
    is_conversation_service_available,
    read_conversation_reply,
    resolve_agy_cli_model,
    resolve_agy_cli_model_for_task,
)
from backend.config import AppConfig, subprocess_hidden_kwargs
from backend.importers import DocumentImporter
from backend.utils import extract_json_payload

__all__ = ["AgyStreamWorker", "AntigravityEngine", "find_agy_bin", "is_conversation_service_available", "resolve_agy_cli_model", "resolve_agy_cli_model_for_task"]


class AntigravityEngine:
    """Manages Antigravity auth caching, warm worker pooling, RPC jobs, and instant cancellation."""

    def __init__(self, config: AppConfig, importer: DocumentImporter) -> None:
        self.config = config
        self.importer = importer
        self._lock = threading.Lock()
        self._jobs: dict[str, dict[str, Any]] = {}
        self._cancelled_jobs: dict[str, float] = {}
        self._worker_pool: list[AgyStreamWorker] = []
        self._status_cache: dict[str, Any] = {"checked_at": 0.0, "result": None}
        self._auth_refreshing = False

    def _remove_worker(self, worker: AgyStreamWorker) -> None:
        with self._lock:
            if worker in self._worker_pool:
                self._worker_pool.remove(worker)

    @staticmethod
    def _cleanup_temp_dir(temp_dir: Any) -> None:
        if temp_dir and Path(temp_dir).exists():
            shutil.rmtree(temp_dir, ignore_errors=True)

    @staticmethod
    def _archive_conversation(conv_id: str) -> None:
        try:
            invoke_conversation_service(
                "UpdateConversation", {"conversationId": conv_id, "annotations": {"archived": True}}
            )
        except Exception:
            pass

    def _warm_async(self, agy_path: str, cli_model: str, count: int = 1) -> None:
        if agy_path and cli_model:
            threading.Thread(target=self.ensure_standby_workers, args=(agy_path, cli_model, count), daemon=True).start()

    def _read_auth_cache(self, agy_path: str) -> dict[str, Any] | None:
        cache_file = self.config.auth_cache_file
        if not agy_path or not cache_file.is_file():
            return None
        try:
            obj = json.loads(cache_file.read_text(encoding="utf-8"))
            if obj.get("agyPath") != agy_path:
                return None
            ts = str(obj.get("checkedAtUtc") or "").replace("Z", "+00:00")
            dt = datetime.datetime.fromisoformat(ts).astimezone(datetime.timezone.utc)
            age = (datetime.datetime.now(datetime.timezone.utc) - dt).total_seconds()
            if age < 86400:
                return {"signedIn": bool(obj.get("signedIn")), "ageSec": age}
        except Exception:
            pass
        return None

    def _write_auth_cache(self, agy_path: str, signed_in: bool) -> None:
        try:
            payload = {"agyPath": agy_path, "signedIn": bool(signed_in), "checkedAtUtc": datetime.datetime.now(datetime.timezone.utc).isoformat()}
            self.config.auth_cache_file.write_text(json.dumps(payload), encoding="utf-8")
        except Exception:
            pass

    def _probe_agy_signed_in(self, agy_path: str) -> bool:
        try:
            proc = subprocess.run(
                [agy_path, "login", "--status"], capture_output=True, text=True,
                encoding="utf-8", errors="replace", timeout=10, **subprocess_hidden_kwargs(),
            )
            return ("Signed in" in (proc.stdout or "")) or (proc.returncode == 0)
        except Exception:
            return False

    @staticmethod
    def _make_auth_res(signed_in: bool, agy_path: str) -> dict[str, Any]:
        return {
            "available": signed_in,
            "mode": "agy_cli" if signed_in else "agy_cli_unauthenticated",
            "signedIn": signed_in,
            "agyPath": agy_path,
        }

    def _start_async_auth_check(self, agy_path: str) -> None:
        if not agy_path:
            return
        with self._lock:
            if self._auth_refreshing:
                return
            self._auth_refreshing = True

        def _worker() -> None:
            signed_in = self._probe_agy_signed_in(agy_path)
            res = self._make_auth_res(signed_in, agy_path)
            self._write_auth_cache(agy_path, signed_in)
            with self._lock:
                self._status_cache["checked_at"] = time.monotonic()
                self._status_cache["result"] = res
                self._auth_refreshing = False

        threading.Thread(target=_worker, daemon=True).start()

    def get_status(self, force_refresh: bool = False, non_blocking: bool = False) -> dict[str, Any]:
        """Return Antigravity availability, backend mode, and sign-in status."""
        agy_path = find_agy_bin()
        if is_conversation_service_available():
            return {"available": True, "mode": "conversation_service", "signedIn": True, "agyPath": agy_path}
        if not agy_path:
            return {"available": False, "mode": "none", "signedIn": False, "agyPath": ""}

        now = time.monotonic()
        with self._lock:
            cached = self._status_cache["result"]
            if not force_refresh and cached and (now - self._status_cache["checked_at"] < 120.0):
                return dict(cached)

        if not force_refresh:
            disk_cache = self._read_auth_cache(agy_path)
            if disk_cache is not None:
                res = self._make_auth_res(disk_cache["signedIn"], agy_path)
                with self._lock:
                    self._status_cache["checked_at"] = now
                    self._status_cache["result"] = res
                if disk_cache["ageSec"] >= 300:
                    self._start_async_auth_check(agy_path)
                return dict(res)
            if non_blocking:
                self._start_async_auth_check(agy_path)
                return self._make_auth_res(True, agy_path)

        signed_in = self._probe_agy_signed_in(agy_path)
        res = self._make_auth_res(signed_in, agy_path)
        self._write_auth_cache(agy_path, signed_in)
        with self._lock:
            self._status_cache["checked_at"] = now
            self._status_cache["result"] = res
        return dict(res)

    def ensure_standby_workers(self, agy_path: str, cli_model: str, desired_idle: int = 1) -> None:
        """Spawn warm idle agy workers up to the requested standby count (max 4 pool total)."""
        if not agy_path or not cli_model:
            return
        capped = max(1, min(3, int(desired_idle or 1)))
        with self._lock:
            alive: list[AgyStreamWorker] = []
            idle_for_model = 0
            for w in self._worker_pool:
                if w.is_alive():
                    alive.append(w)
                    if not w.busy and w.model == cli_model:
                        idle_for_model += 1
            self._worker_pool[:] = alive
            to_spawn = min(max(0, 4 - len(alive)), max(0, capped - idle_for_model))

        for _ in range(to_spawn):
            try:
                w = AgyStreamWorker(agy_path, cli_model, self.config.root_dir, on_dispose=self._remove_worker)
                with self._lock:
                    self._worker_pool.append(w)
            except Exception:
                break

    def _acquire_worker(self, agy_path: str, cli_model: str, prefer_fresh: bool = False) -> AgyStreamWorker:
        chosen: AgyStreamWorker | None = None
        with self._lock:
            alive: list[AgyStreamWorker] = []
            for w in self._worker_pool:
                if w.is_alive():
                    alive.append(w)
                    if not w.busy and w.model == cli_model:
                        if prefer_fresh:
                            if w.turns_used == 0 and chosen is None:
                                chosen = w
                        elif chosen is None or w.turns_used < chosen.turns_used:
                            chosen = w
            self._worker_pool[:] = alive
            if chosen is not None:
                chosen.busy = True
                chosen.last_used_mono = time.monotonic()
                return chosen

        fresh = AgyStreamWorker(agy_path, cli_model, self.config.root_dir, on_dispose=self._remove_worker)
        fresh.busy = True
        fresh.last_used_mono = time.monotonic()
        with self._lock:
            self._worker_pool.append(fresh)
        return fresh

    def warm_workers(self, req_body: dict[str, Any]) -> None:
        """Asynchronously pre-warm standby workers for the requested model and task type."""
        ag = self.get_status(non_blocking=True)
        if not (ag["available"] and ag["mode"] == "agy_cli" and ag["agyPath"]):
            return
        cli_m = resolve_agy_cli_model_for_task(
            str(req_body.get("model") or "flash"),
            str(req_body.get("taskType") or "parse_pdf_text"),
            bool(req_body.get("fastParse", True)),
        )
        self._warm_async(ag["agyPath"], cli_m, int(req_body.get("count") or 2))

    def prewarm_on_boot(self) -> None:
        """Start background auth check and 1 standby low-latency worker after server socket bind."""
        if is_conversation_service_available():
            return
        boot_agy = find_agy_bin()
        if not boot_agy:
            return
        boot_cache = self._read_auth_cache(boot_agy)
        if boot_cache and boot_cache["signedIn"]:
            self._warm_async(boot_agy, "gemini-helium-low", 1)
            if boot_cache["ageSec"] >= 300:
                self._start_async_auth_check(boot_agy)
        else:
            self._start_async_auth_check(boot_agy)

    def start_job(self, job_req: dict[str, Any]) -> tuple[dict[str, Any], int]:
        """Validate, build prompt, and launch an async Antigravity job."""
        ag = self.get_status()
        if not ag["available"]:
            err_msg = (
                "Antigravity CLI is installed but not signed in. Please run 'agy login' or the setup script to sign in."
                if ag["mode"] == "agy_cli_unauthenticated"
                else "Antigravity service is unavailable. Please install Antigravity CLI (agy) or start from inside Antigravity."
            )
            return {"ok": False, "error": err_msg}, 503

        read_tool = "view_file" if ag["mode"] == "agy_cli" else "read_file"
        task_type = str(job_req.get("taskType") or "ask")
        ag_model = str(job_req.get("model") or "flash").strip()
        if not ag_model or len(ag_model) > 80 or not re.match(r"^[a-zA-Z0-9_\-\.\(\) ]+$", ag_model):
            ag_model = "flash"

        job_uid = uuid.uuid4().hex[:12]
        try:
            built = build_antigravity_prompt(
                task_type, job_req, read_tool, job_uid, self.config, self.importer.render_pdf_pages_to_jpegs
            )
        except PromptBuildError as exc:
            return {"ok": False, "error": exc.message}, exc.status_code

        cli_model = resolve_agy_cli_model_for_task(ag_model, task_type, bool(job_req.get("fastParse", True)))

        if ag["mode"] == "conversation_service":
            create_payload: dict[str, Any] = {
                "title": built.conv_title,
                "model": cli_model,
                "tags": ["ai-reading-companion"],
                "prompt": [{"text": built.prompt_text}],
            }
            if os.environ.get("ANTIGRAVITY_PROJECT_ID"):
                create_payload["projectId"] = os.environ["ANTIGRAVITY_PROJECT_ID"]
            create_res = invoke_conversation_service("CreateConversation", create_payload)
            conv_id = str(create_res.get("conversation", create_res).get("id") or "")
            if not conv_id:
                self._cleanup_temp_dir(built.temp_dir)
                return {"ok": False, "error": "CreateConversation did not return an id"}, 500
            with self._lock:
                self._jobs[conv_id] = {
                    "backend": "conversation_service", "taskType": task_type, "tempDir": built.temp_dir,
                    "startedAt": time.monotonic(), "sawRunning": False, "questionText": built.question_text,
                }
            return {"ok": True, "jobId": conv_id}, 200

        max_turns = 8 if task_type in ("lookup_word", "rate_difficulty", "scan_toc") else (
            3 if task_type in ("parse_pdf_text", "parse_text", "parse_pdf") else 1
        )
        worker = self._acquire_worker(ag["agyPath"], cli_model, prefer_fresh=(max_turns == 1))
        final_prompt = (
            f"NEW INDEPENDENT TASK - completely ignore all previous turns and articles in this session.\n\n{built.prompt_text}"
            if worker.turns_used > 0
            else built.prompt_text
        )
        job_state: dict[str, Any] = {
            "backend": "agy_cli_pool", "worker": worker, "cliModel": cli_model, "agyPath": ag["agyPath"],
            "maxTurns": max_turns, "partialParts": [], "turnDone": False, "eof": False,
            "resultStatus": "", "reply": "", "cliError": "", "taskType": task_type,
            "tempDir": built.temp_dir, "startedAt": time.monotonic(), "questionText": built.question_text,
        }
        try:
            worker.send_prompt(final_prompt, job_state)
        except Exception:
            worker.dispose()
            worker = self._acquire_worker(ag["agyPath"], cli_model, prefer_fresh=True)
            job_state["worker"] = worker
            try:
                worker.send_prompt(built.prompt_text, job_state)
            except Exception:
                worker.dispose()
                self._cleanup_temp_dir(built.temp_dir)
                raise

        with self._lock:
            self._jobs[job_uid] = job_state
        return {"ok": True, "jobId": job_uid}, 200

    def cancel_job(self, cancel_id: str) -> tuple[dict[str, Any], int]:
        """Cancel an active AI job immediately, disposing its worker and pre-warming a replacement."""
        with self._lock:
            c_job = self._jobs.pop(cancel_id, None)
            if c_job is not None:
                if len(self._cancelled_jobs) > 200:
                    self._cancelled_jobs.clear()
                self._cancelled_jobs[cancel_id] = time.monotonic()

        if c_job is None:
            return {"ok": True, "cancelled": False, "reason": "not_found_or_completed"}, 200

        if c_job.get("backend") == "agy_cli_pool":
            if c_job.get("worker"):
                c_job["worker"].dispose()
            self._warm_async(str(c_job.get("agyPath") or ""), str(c_job.get("cliModel") or ""), 1)
        elif os.environ.get("ANTIGRAVITY_LS_ADDRESS"):
            self._archive_conversation(cancel_id)

        self._cleanup_temp_dir(c_job.get("tempDir"))
        return {"ok": True, "cancelled": True, "jobId": cancel_id}, 200

    def poll_job(self, job_id: str) -> tuple[dict[str, Any] | str, int]:
        """Poll streaming progress or final parsed JSON result for an active AI job."""
        with self._lock:
            was_cancelled = job_id in self._cancelled_jobs
            raw_job = self._jobs.get(job_id)

        if was_cancelled:
            return {"done": True, "ok": False, "cancelled": True, "error": "Job cancelled by user"}, 200
        if raw_job is None:
            return {"done": True, "ok": False, "error": "Unknown or expired jobId"}, 404

        job = raw_job
        reply = ""

        if job["backend"] == "agy_cli_pool":
            worker: AgyStreamWorker = job["worker"]
            elapsed = time.monotonic() - job["startedAt"]
            with worker.lock:
                turn_done = job["turnDone"]
                eof = job["eof"]
                partial_txt = "".join(job["partialParts"])
                result_status = job["resultStatus"]
                reply = job["reply"]
                cli_error = job["cliError"]
                stderr_tail = worker.stderr_tail

            if not turn_done and not eof and worker.is_alive():
                if elapsed > 190:
                    worker.dispose()
                    self._cleanup_temp_dir(job["tempDir"])
                    with self._lock:
                        self._jobs.pop(job_id, None)
                    return {"done": True, "ok": False, "error": "Antigravity CLI timed out"}, 200
                return {"done": False, "state": "RUN_STATE_RUNNING", "partialText": partial_txt}, 200

            if not cli_error and stderr_tail.strip():
                cli_error = stderr_tail.strip()[:400]
            with worker.lock:
                worker.active_job = None
            worker.turns_used += 1
            worker.last_used_mono = time.monotonic()
            can_reuse = (
                turn_done and result_status == "SUCCESS" and worker.is_alive() and worker.turns_used < job["maxTurns"]
            )
            with self._lock:
                self._jobs.pop(job_id, None)
                if can_reuse:
                    worker.busy = False
            if not can_reuse:
                worker.dispose()
                if job["maxTurns"] == 1 or job["cliModel"].endswith("-low"):
                    self._warm_async(job["agyPath"], job["cliModel"], 1)

            self._cleanup_temp_dir(job["tempDir"])

            if result_status != "SUCCESS" and not reply.strip():
                msg = (
                    f"Antigravity CLI failed: {cli_error}"
                    if cli_error
                    else f"Antigravity CLI returned status '{result_status}' with empty response"
                )
                return {"done": True, "ok": False, "error": msg}, 200
        else:
            conv_res = invoke_conversation_service("GetConversation", {"conversationId": job_id})
            run_state = str((conv_res.get("conversation", conv_res).get("state") or {}).get("runState") or "RUN_STATE_IDLE")
            if run_state == "RUN_STATE_RUNNING":
                job["sawRunning"] = True
            reply = read_conversation_reply(job_id)
            elapsed = time.monotonic() - job["startedAt"]
            if elapsed > 330:
                self._archive_conversation(job_id)
                self._cleanup_temp_dir(job["tempDir"])
                with self._lock:
                    self._jobs.pop(job_id, None)
                return {"done": True, "ok": False, "error": "Antigravity conversation timed out"}, 200
            if not (run_state == "RUN_STATE_IDLE" and (bool(reply.strip()) or (job["sawRunning"] and elapsed > 2) or elapsed > 25)):
                return {"done": False, "state": run_state, "partialText": reply}, 200
            self._archive_conversation(job_id)
            self._cleanup_temp_dir(job["tempDir"])
            with self._lock:
                self._jobs.pop(job_id, None)

        clean_json = extract_json_payload(reply)
        if clean_json:
            return '{"done":true,"ok":true,"result":' + clean_json + "}", 200
        if job["taskType"] in ("ask", "ask_voice") and reply.strip():
            plain = re.sub(r"\s+", " ", re.sub(r"[#*`>\-_~]", "", reply)).strip()[:180]
            return {"done": True, "ok": True, "result": {
                "user_question_transcript": job["questionText"] or "（提问）",
                "answer_markdown": reply, "spoken_reply": plain, "key_takeaway": None,
            }}, 200
        return {"done": True, "ok": False, "error": "Antigravity returned no valid parsed result"}, 200

    def has_active_jobs(self) -> bool:
        """Return True if any Antigravity AI job is currently running."""
        with self._lock:
            return bool(self._jobs)

    def prune_idle_workers(self) -> None:
        """Dispose dead or long-idle warm agy workers and reap orphaned jobs to bound memory usage."""
        now = time.monotonic()
        to_dispose: list[AgyStreamWorker] = []
        orphan_jobs: list[tuple[str, dict[str, Any]]] = []
        with self._lock:
            idle_kept = 0
            for w in list(self._worker_pool):
                if not w.is_alive():
                    to_dispose.append(w)
                elif not w.busy:
                    idle_sec = now - w.last_used_mono
                    if idle_sec > 360.0 or (idle_kept >= 2 and idle_sec > 90.0):
                        to_dispose.append(w)
                    else:
                        idle_kept += 1
            for jid in list(self._jobs.keys()):
                job = self._jobs[jid]
                max_age = 360.0 if job.get("backend") == "conversation_service" else 240.0
                if now - float(job.get("startedAt") or now) > max_age:
                    orphan_jobs.append((jid, self._jobs.pop(jid)))
            for cid in [k for k, ts in self._cancelled_jobs.items() if now - ts > 600.0]:
                self._cancelled_jobs.pop(cid, None)
        for w in to_dispose:
            w.dispose()
        for jid, job in orphan_jobs:
            if job.get("backend") == "agy_cli_pool" and job.get("worker"):
                w_ref: AgyStreamWorker = job["worker"]
                with w_ref.lock:
                    owns_job = w_ref.active_job is job
                if owns_job:
                    w_ref.dispose()
            elif job.get("backend") == "conversation_service" and os.environ.get("ANTIGRAVITY_LS_ADDRESS"):
                self._archive_conversation(jid)
            self._cleanup_temp_dir(job.get("tempDir"))

    def shutdown_all(self) -> None:
        """Terminate all pooled agy child processes and remove temporary job directories."""
        with self._lock:
            workers = list(self._worker_pool)
            jobs = list(self._jobs.values())
            self._jobs.clear()
        for w in workers:
            w.dispose()
        for job in jobs:
            self._cleanup_temp_dir(job.get("tempDir"))
