"""Cross-platform local offline WAV TTS fallback adapter (Windows System.Speech / macOS say)."""

from __future__ import annotations

import atexit
import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import weakref
from pathlib import Path

from backend.config import AppConfig, subprocess_hidden_kwargs


class LocalTtsService:
    """Synthesizes offline WAV speech via native OS TTS tools when browser voices are unavailable."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config
        self._lock = threading.Lock()
        self._mac_voices_cache: list[dict[str, str]] | None = None
        self._win_proc: subprocess.Popen[str] | None = None

        weak_self = weakref.ref(self)

        def _cleanup_on_exit() -> None:
            inst = weak_self()
            if inst is not None:
                inst.shutdown()

        atexit.register(_cleanup_on_exit)

    def _dispose_win_daemon_locked(self) -> None:
        """Terminate and release the persistent Windows TTS PowerShell daemon (caller holds _lock)."""
        proc = self._win_proc
        self._win_proc = None
        if proc is None:
            return
        try:
            if proc.stdin is not None:
                proc.stdin.close()
        except Exception:
            pass
        try:
            if proc.poll() is None:
                proc.wait(timeout=1.5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
            try:
                proc.wait(timeout=1.0)
            except Exception:
                pass
        finally:
            try:
                if proc.stdout is not None:
                    proc.stdout.close()
            except Exception:
                pass

    def shutdown(self) -> None:
        """Stop the lazy persistent Windows TTS worker if it was started."""
        with self._lock:
            self._dispose_win_daemon_locked()

    def _ensure_win_daemon_locked(self) -> subprocess.Popen[str]:
        """Lazily start or reuse the persistent Windows TTS PowerShell daemon (caller holds _lock)."""
        proc = self._win_proc
        if proc is not None and proc.poll() is None and proc.stdin is not None and proc.stdout is not None:
            return proc
        if proc is not None:
            self._dispose_win_daemon_locked()

        proc = subprocess.Popen(
            [
                "powershell.exe",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                str(self.config.win_tts_ps1),
                "-Daemon",
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            **subprocess_hidden_kwargs(),
        )
        self._win_proc = proc
        return proc

    @staticmethod
    def _readline_with_timeout(stream: object, timeout: float = 25.0) -> str:
        """Read a single line from a daemon stdout pipe without risking an indefinite block."""
        out: list[str] = []
        err: list[BaseException] = []

        def _reader() -> None:
            try:
                out.append(stream.readline())  # type: ignore[attr-defined]
            except BaseException as exc:
                err.append(exc)

        t = threading.Thread(target=_reader, daemon=True)
        t.start()
        t.join(timeout)
        if t.is_alive():
            raise TimeoutError("Windows TTS daemon timed out")
        if err:
            raise err[0]
        return out[0] if out else ""

    def _synthesize_windows_daemon(self, text: str, target_lang: str) -> bytes | None:
        """Synthesize via the persistent PowerShell daemon, returning None on pipe or worker error."""
        with self._lock:
            try:
                proc = self._ensure_win_daemon_locked()
                if proc.stdin is None or proc.stdout is None:
                    raise RuntimeError("Windows TTS daemon stdio pipes are unavailable")

                with tempfile.TemporaryDirectory(prefix="ai_reader_tts_") as tmp_dir:
                    wav_path = Path(tmp_dir) / "out.wav"
                    request_line = json.dumps(
                        {"text": text, "out": str(wav_path), "lang": target_lang},
                        ensure_ascii=True,
                    )
                    proc.stdin.write(request_line + "\n")
                    proc.stdin.flush()

                    response_line = self._readline_with_timeout(proc.stdout, timeout=25.0)
                    if not response_line:
                        raise RuntimeError("Windows TTS daemon exited unexpectedly")

                    response = json.loads(response_line.lstrip("\ufeff"))
                    if not isinstance(response, dict) or response.get("ok") is not True:
                        raise RuntimeError(f"Windows TTS daemon error: {response}")
                    if not wav_path.is_file() or wav_path.stat().st_size == 0:
                        raise RuntimeError("Windows TTS daemon did not produce WAV output")
                    return wav_path.read_bytes()
            except Exception:
                self._dispose_win_daemon_locked()
                return None

    def _synthesize_windows_oneshot(self, text: str, target_lang: str) -> bytes:
        """Fallback one-shot PowerShell synthesis when the persistent daemon is unavailable."""
        with tempfile.TemporaryDirectory(prefix="ai_reader_tts_") as tmp_dir:
            txt_path = Path(tmp_dir) / "input.txt"
            wav_path = Path(tmp_dir) / "out.wav"
            txt_path.write_text(text, encoding="utf-8")

            proc = subprocess.run(
                [
                    "powershell.exe",
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    str(self.config.win_tts_ps1),
                    "-InputTextFile",
                    str(txt_path),
                    "-OutputWavFile",
                    str(wav_path),
                    "-Lang",
                    target_lang,
                ],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=60,
                **subprocess_hidden_kwargs(),
            )
            if proc.returncode != 0 or not wav_path.is_file():
                err = (proc.stderr or proc.stdout or "").strip()
                raise RuntimeError(f"Windows local TTS failed: {err}")
            return wav_path.read_bytes()

    def _list_macos_voices(self) -> list[dict[str, str]]:
        with self._lock:
            if self._mac_voices_cache is not None:
                return self._mac_voices_cache

        voices: list[dict[str, str]] = []
        if shutil.which("say"):
            try:
                out = subprocess.check_output(
                    ["say", "-v", "?"],
                    text=True,
                    timeout=10,
                    stderr=subprocess.DEVNULL,
                )
                for line in out.splitlines():
                    match = re.match(r"^(.+?)\s+([a-z]{2,3}[_-][A-Za-z0-9]{2,4})\s+#", line)
                    if match:
                        voices.append(
                            {
                                "name": match.group(1).strip(),
                                "locale": match.group(2).replace("_", "-"),
                            }
                        )
            except Exception:
                pass

        with self._lock:
            self._mac_voices_cache = voices
        return voices

    def _synthesize_windows(self, text: str, target_lang: str) -> bytes:
        if not self.config.win_tts_ps1.is_file():
            raise RuntimeError(f"Windows local TTS helper script missing: {self.config.win_tts_ps1}")

        wav_bytes = self._synthesize_windows_daemon(text, target_lang)
        if wav_bytes is not None:
            return wav_bytes
        return self._synthesize_windows_oneshot(text, target_lang)

    def _synthesize_macos(self, text: str, target_lang: str) -> bytes:
        if not shutil.which("say") or not shutil.which("afconvert"):
            raise RuntimeError("macOS 'say' or 'afconvert' tool is not available on this system")

        norm = (target_lang or "en-GB").strip().replace("_", "-")
        base = norm.split("-")[0].lower()
        voices = self._list_macos_voices()
        chosen_voice = ""
        for v in voices:
            if v["locale"].lower() == norm.lower():
                chosen_voice = v["name"]
                break
        if not chosen_voice and base:
            for v in voices:
                if v["locale"].split("-")[0].lower() == base:
                    chosen_voice = v["name"]
                    break
        if not chosen_voice:
            for v in voices:
                if v["locale"].lower().startswith("en"):
                    chosen_voice = v["name"]
                    break

        with tempfile.TemporaryDirectory(prefix="ai_reader_tts_") as tmp_dir:
            txt_path = Path(tmp_dir) / "input.txt"
            aiff_path = Path(tmp_dir) / "out.aiff"
            wav_path = Path(tmp_dir) / "out.wav"
            txt_path.write_text(text, encoding="utf-8")

            cmd = ["say"]
            if chosen_voice:
                cmd.extend(["-v", chosen_voice])
            cmd.extend(["-f", str(txt_path), "-o", str(aiff_path)])
            subprocess.run(cmd, check=True, timeout=60, capture_output=True)
            subprocess.run(
                ["afconvert", "-f", "WAVE", "-d", "LEI16@22050", str(aiff_path), str(wav_path)],
                check=True,
                timeout=60,
                capture_output=True,
            )
            return wav_path.read_bytes()

    def synthesize_wav(self, text: str, target_lang: str) -> bytes:
        """Synthesize text into WAV bytes using the active platform's native TTS backend."""
        lang = (target_lang or "en-GB").strip() or "en-GB"
        if sys.platform == "win32":
            return self._synthesize_windows(text, lang)
        if sys.platform == "darwin":
            return self._synthesize_macos(text, lang)
        raise RuntimeError(f"Local offline TTS is not supported on platform '{sys.platform}'")
