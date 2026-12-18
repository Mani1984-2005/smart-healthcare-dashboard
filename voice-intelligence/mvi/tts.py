"""Modular local offline Text-to-Speech (TTS) engine and non-blocking service."""

from __future__ import annotations

import io
import os
from pathlib import Path
import queue
import subprocess
import tempfile
import threading
from abc import ABC, abstractmethod

import numpy as np
from scipy.io import wavfile

from mvi.config import MVIConfig


class TTSError(RuntimeError):
    """Raised when local TTS synthesis or playback fails."""


class BaseTTSEngine(ABC):
    """Abstract interface allowing pluggable local TTS engines (Windows SAPI, Piper, etc.)."""

    @abstractmethod
    def speak_sync(self, text: str) -> None:
        """Speak text synchronously."""

    @abstractmethod
    def stop(self) -> None:
        """Interrupt any active speech playback."""

    def synthesize_wav_bytes(self, text: str) -> bytes:
        """Synthesize text offline into WAV audio bytes (optional engine capability)."""
        raise TTSError(f"{type(self).__name__} does not support WAV byte synthesis.")


class NullTTSEngine(BaseTTSEngine):
    """No-op TTS engine used when TTS is disabled or in headless tests."""

    def speak_sync(self, text: str) -> None:
        return None

    def stop(self) -> None:
        return None

    def synthesize_wav_bytes(self, text: str) -> bytes:
        if not text or not text.strip():
            raise TTSError("Speech text must not be empty.")
        buf = io.BytesIO()
        silent = np.zeros(1600, dtype=np.int16)  # 0.1s @ 16 kHz mono
        wavfile.write(buf, 16000, silent)
        return buf.getvalue()


class WindowsSAPITTSEngine(BaseTTSEngine):
    """Offline Windows System.Speech TTS engine using built-in SAPI voices."""

    def __init__(
        self,
        rate: int = 0,
        volume: int = 100,
        voice: str | None = None,
    ) -> None:
        self.rate = rate
        self.volume = volume
        self.voice = voice
        self._lock = threading.Lock()
        self._active_proc: subprocess.Popen[str] | None = None

    def speak_sync(self, text: str) -> None:
        if not text or not text.strip():
            return

        ps_script = (
            "Add-Type -AssemblyName System.Speech; "
            "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            "$synth.Rate = [int]$env:MVI_TTS_INTERNAL_RATE; "
            "$synth.Volume = [int]$env:MVI_TTS_INTERNAL_VOL; "
            "if ($env:MVI_TTS_INTERNAL_VOICE) { "
            "  try { $synth.SelectVoice($env:MVI_TTS_INTERNAL_VOICE) } catch {} "
            "} "
            "$synth.Speak($env:MVI_TTS_INTERNAL_TEXT);"
        )

        env = os.environ.copy()
        env["MVI_TTS_INTERNAL_TEXT"] = text.strip()
        env["MVI_TTS_INTERNAL_RATE"] = str(self.rate)
        env["MVI_TTS_INTERNAL_VOL"] = str(self.volume)
        env["MVI_TTS_INTERNAL_VOICE"] = self.voice or ""

        try:
            with self._lock:
                proc = subprocess.Popen(
                    [
                        "powershell.exe",
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        ps_script,
                    ],
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    text=True,
                )
                self._active_proc = proc

            _, stderr = proc.communicate(timeout=45)
            if proc.returncode not in (0, None):
                raise TTSError(
                    f"Windows TTS exited with code {proc.returncode}: {(stderr or '').strip()}"
                )
        except subprocess.TimeoutExpired as exc:
            self.stop()
            raise TTSError("Windows TTS playback timed out.") from exc
        except FileNotFoundError as exc:
            raise TTSError("powershell.exe is not available for Windows TTS.") from exc
        except TTSError:
            raise
        except Exception as exc:
            raise TTSError(f"Windows TTS playback failed: {exc}") from exc
        finally:
            with self._lock:
                self._active_proc = None

    def stop(self) -> None:
        with self._lock:
            proc = self._active_proc
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                except Exception:
                    pass
                self._active_proc = None

    def synthesize_wav_bytes(self, text: str) -> bytes:
        """Synthesize text offline to WAV bytes using Windows SAPI without temp-file leaks."""
        if not text or not text.strip():
            raise TTSError("Speech text must not be empty.")

        ps_script = (
            "Add-Type -AssemblyName System.Speech; "
            "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            "try { "
            "  $synth.Rate = [int]$env:MVI_TTS_INTERNAL_RATE; "
            "  $synth.Volume = [int]$env:MVI_TTS_INTERNAL_VOL; "
            "  if ($env:MVI_TTS_INTERNAL_VOICE) { "
            "    try { $synth.SelectVoice($env:MVI_TTS_INTERNAL_VOICE) } catch {} "
            "  } "
            "  $synth.SetOutputToWaveFile($env:MVI_TTS_INTERNAL_OUT); "
            "  $synth.Speak($env:MVI_TTS_INTERNAL_TEXT); "
            "} finally { "
            "  $synth.SetOutputToNull(); "
            "  $synth.Dispose(); "
            "}"
        )

        with tempfile.TemporaryDirectory(prefix="mvi_tts_") as tmpdir:
            out_path = Path(tmpdir) / "speech.wav"
            env = os.environ.copy()
            env["MVI_TTS_INTERNAL_TEXT"] = text.strip()
            env["MVI_TTS_INTERNAL_RATE"] = str(self.rate)
            env["MVI_TTS_INTERNAL_VOL"] = str(self.volume)
            env["MVI_TTS_INTERNAL_VOICE"] = self.voice or ""
            env["MVI_TTS_INTERNAL_OUT"] = str(out_path)

            try:
                proc = subprocess.Popen(
                    [
                        "powershell.exe",
                        "-NoProfile",
                        "-NonInteractive",
                        "-Command",
                        ps_script,
                    ],
                    env=env,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    text=True,
                )
                _, stderr = proc.communicate(timeout=45)
                if proc.returncode not in (0, None):
                    raise TTSError(
                        f"Windows TTS WAV synthesis exited with code {proc.returncode}: {(stderr or '').strip()}"
                    )
                if not out_path.is_file():
                    raise TTSError("Windows TTS did not produce a WAV output file.")
                wav_bytes = out_path.read_bytes()
            except subprocess.TimeoutExpired as exc:
                proc.terminate()
                raise TTSError("Windows TTS WAV synthesis timed out.") from exc
            except FileNotFoundError as exc:
                raise TTSError("powershell.exe is not available for Windows TTS.") from exc
            except TTSError:
                raise
            except Exception as exc:
                raise TTSError(f"Windows TTS WAV synthesis failed: {exc}") from exc

        if len(wav_bytes) < 44 or wav_bytes[:4] != b"RIFF" or wav_bytes[8:12] != b"WAVE":
            raise TTSError("Generated audio is not a valid WAV stream.")
        return wav_bytes


def synthesize_wav_bytes(
    text: str,
    *,
    rate: int = 0,
    volume: int = 100,
    voice: str | None = None,
    engine: BaseTTSEngine | None = None,
) -> bytes:
    """Synthesize spoken text into offline WAV bytes using a local TTS engine."""
    if not isinstance(text, str) or not text.strip():
        raise TTSError("Speech text must not be empty.")
    if not (-10 <= rate <= 10):
        raise TTSError(f"TTS rate must be between -10 and 10, got {rate}.")
    if not (0 <= volume <= 100):
        raise TTSError(f"TTS volume must be between 0 and 100, got {volume}.")

    active_engine = (
        engine
        if engine is not None
        else WindowsSAPITTSEngine(rate=rate, volume=volume, voice=voice)
    )
    return active_engine.synthesize_wav_bytes(text)


class TTSService:
    """Non-blocking background TTS playback queue with graceful shutdown."""

    def __init__(
        self,
        config: MVIConfig,
        engine: BaseTTSEngine | None = None,
    ) -> None:
        self.config = config
        self.engine: BaseTTSEngine = (
            engine
            if engine is not None
            else (
                WindowsSAPITTSEngine(
                    rate=config.tts_rate,
                    volume=config.tts_volume,
                    voice=config.tts_voice,
                )
                if config.tts_enabled
                else NullTTSEngine()
            )
        )
        self._queue: queue.Queue[str | None] = queue.Queue()
        self._stop_event = threading.Event()
        self._worker: threading.Thread | None = None
        self.last_error: str | None = None

    def start(self) -> None:
        if self._worker is not None and self._worker.is_alive():
            return
        self._stop_event.clear()
        self._worker = threading.Thread(
            target=self._run_worker,
            name="mvi-tts-worker",
            daemon=True,
        )
        self._worker.start()

    def speak(self, text: str, wait: bool = False) -> None:
        """Enqueue text for spoken playback; optionally wait for completion."""
        if not self.config.tts_enabled or not text or not text.strip():
            return
        if self._worker is None or not self._worker.is_alive():
            self.start()
        self._queue.put(text)
        if wait:
            self._queue.join()

    def shutdown(self) -> None:
        """Stop active speech, drain queue, and terminate worker cleanly."""
        self._stop_event.set()
        self.engine.stop()
        while not self._queue.empty():
            try:
                self._queue.get_nowait()
                self._queue.task_done()
            except queue.Empty:
                break
        if self._worker is not None and self._worker.is_alive():
            self._queue.put(None)
            self._worker.join(timeout=3.0)
        self._worker = None

    def _run_worker(self) -> None:
        while not self._stop_event.is_set():
            item = self._queue.get()
            try:
                if item is None:
                    break
                if not self._stop_event.is_set():
                    self.engine.speak_sync(item)
            except Exception as exc:
                self.last_error = str(exc)
                print(f"MVI TTS Warning: {exc}")
            finally:
                self._queue.task_done()
