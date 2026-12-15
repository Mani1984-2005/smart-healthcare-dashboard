"""Tests for optional offline noise suppression."""

import numpy as np
import pytest

from mvi import audio as mvi_audio
from mvi import main as mvi_main
from mvi.config import MVIConfig, load_config
from mvi.noise_suppression import enhance_audio, is_valid_noise_profile, suppress_background_noise
from mvi.stt import TranscriptionResult


SAMPLE_RATE = 16000


def make_signal():
    rng = np.random.default_rng(42)
    duration = 2.0
    time = np.arange(int(SAMPLE_RATE * duration)) / SAMPLE_RATE

    speech = (
        0.25 * np.sin(2 * np.pi * 220 * time)
        + 0.12 * np.sin(2 * np.pi * 440 * time)
    ).astype(np.float32)

    noise = rng.normal(0, 0.025, speech.size).astype(np.float32)
    noisy = speech + noise

    noise_reference = rng.normal(
        0, 0.025, int(SAMPLE_RATE * 0.5)
    ).astype(np.float32)

    return noisy, noise_reference


def test_output_preserves_shape_and_dtype():
    noisy, profile = make_signal()

    result = suppress_background_noise(
        noisy, profile, SAMPLE_RATE
    )

    assert result.shape == noisy.shape
    assert result.dtype == np.float32
    assert np.isfinite(result).all()


def test_noise_suppression_returns_finite_audio():
    noisy, profile = make_signal()

    result = suppress_background_noise(
        noisy, profile, SAMPLE_RATE
    )

    assert np.isfinite(result).all()
    assert np.max(np.abs(result)) <= 1.0


def test_short_noise_profile_returns_original():
    noisy, _ = make_signal()
    short_profile = np.zeros(100, dtype=np.float32)

    result = suppress_background_noise(
        noisy, short_profile, SAMPLE_RATE
    )

    np.testing.assert_array_equal(result, noisy)


@pytest.mark.parametrize("strength", [-1.0, 3.0])
def test_invalid_strength_returns_original(strength):
    noisy, profile = make_signal()

    result = suppress_background_noise(
        noisy, profile, SAMPLE_RATE, strength=strength
    )

    np.testing.assert_array_equal(result, noisy)


def test_invalid_spectral_floor_returns_original():
    noisy, profile = make_signal()

    result = suppress_background_noise(
        noisy, profile, SAMPLE_RATE, spectral_floor=0.0
    )

    np.testing.assert_array_equal(result, noisy)


def test_non_finite_input_returns_original():
    noisy, profile = make_signal()
    noisy[100] = np.nan

    result = suppress_background_noise(
        noisy, profile, SAMPLE_RATE
    )

    np.testing.assert_array_equal(result, noisy)


def test_silent_noise_profile_returns_original():
    noisy, _ = make_signal()
    profile = np.zeros(SAMPLE_RATE, dtype=np.float32)

    result = suppress_background_noise(
        noisy, profile, SAMPLE_RATE
    )

    np.testing.assert_array_equal(result, noisy)

def test_suppression_improves_synthetic_speech_snr():
    rng = np.random.default_rng(123)
    duration = 2.0
    time = np.arange(int(SAMPLE_RATE * duration)) / SAMPLE_RATE

    clean = (
        0.25 * np.sin(2 * np.pi * 220 * time)
        + 0.12 * np.sin(2 * np.pi * 440 * time)
    ).astype(np.float32)

    noise = rng.normal(0, 0.025, clean.size).astype(np.float32)
    noisy = clean + noise

    profile = rng.normal(
        0, 0.025, SAMPLE_RATE
    ).astype(np.float32)

    enhanced = suppress_background_noise(
        noisy, profile, SAMPLE_RATE
    )

    def snr_db(reference, observed):
        error = observed - reference
        return 10 * np.log10(
            np.mean(reference ** 2) /
            (np.mean(error ** 2) + 1e-12)
        )

    before = snr_db(clean, noisy)
    after = snr_db(clean, enhanced)

    print(f"\nSNR before: {before:.2f} dB")
    print(f"SNR after:  {after:.2f} dB")

    assert after > before


class _MockInputStream:
    def __init__(self, chunks, *, raise_on_enter=False):
        self._chunks = chunks
        self._raise_on_enter = raise_on_enter

    def __call__(self, *, callback, **_kwargs):
        self._callback = callback
        return self

    def __enter__(self):
        if self._raise_on_enter:
            raise RuntimeError("mock stream failure")
        for chunk in self._chunks:
            self._callback(chunk.reshape(-1, 1), len(chunk), None, None)
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


def test_noise_suppression_disabled_by_default_and_configurable():
    default_cfg = MVIConfig()
    assert default_cfg.noise_suppression_enabled is False

    enabled_cfg = load_config({"MVI_NOISE_SUPPRESSION": "true"})
    assert enabled_cfg.noise_suppression_enabled is True


def test_successful_noise_calibration(monkeypatch):
    rng = np.random.default_rng(7)
    chunks = [rng.normal(0.0, 0.01, 1024).astype(np.float32) for _ in range(24)]
    monkeypatch.setattr(mvi_audio.sd, "InputStream", _MockInputStream(chunks))

    cfg = MVIConfig(noise_suppression_enabled=True)
    profile = mvi_audio.calibrate_noise_profile(cfg, device_id=0, duration_seconds=1.5)

    assert profile is not None
    assert profile.dtype == np.float32
    assert profile.ndim == 1
    assert profile.size >= int(cfg.sample_rate * 0.25)
    valid, reason = is_valid_noise_profile(profile, cfg.sample_rate)
    assert valid is True
    assert reason == "valid"


@pytest.mark.parametrize(
    "chunks,raise_err",
    [
        ([np.zeros(1024, dtype=np.float32) for _ in range(20)], False),
        ([np.full(1024, 0.5, dtype=np.float32) for _ in range(20)], False),
        ([np.full(1024, np.nan, dtype=np.float32) for _ in range(20)], False),
        ([np.ones(1024, dtype=np.float32) * 0.01 for _ in range(2)], False),
        ([], True),
    ],
)
def test_invalid_or_insufficient_calibration_returns_none(monkeypatch, chunks, raise_err):
    monkeypatch.setattr(
        mvi_audio.sd,
        "InputStream",
        _MockInputStream(chunks, raise_on_enter=raise_err),
    )
    cfg = MVIConfig(noise_suppression_enabled=True)
    profile = mvi_audio.calibrate_noise_profile(cfg, device_id=0, duration_seconds=1.5)
    assert profile is None


def test_enhance_audio_disabled_and_fallback_behaviors(monkeypatch):
    noisy, profile = make_signal()

    disabled = enhance_audio(noisy, SAMPLE_RATE, enabled=False, noise_profile=profile)
    assert disabled.applied is False
    assert disabled.reason == "disabled"
    np.testing.assert_array_equal(disabled.samples, noisy)

    no_prof = enhance_audio(noisy, SAMPLE_RATE, enabled=True, noise_profile=None)
    assert no_prof.applied is False
    assert no_prof.reason == "missing_noise_profile"
    np.testing.assert_array_equal(no_prof.samples, noisy)

    def _boom(*_args, **_kwargs):
        raise RuntimeError("stft crash")

    monkeypatch.setattr("mvi.noise_suppression.suppress_background_noise", _boom)
    errored = enhance_audio(noisy, SAMPLE_RATE, enabled=True, noise_profile=profile)
    assert errored.applied is False
    assert errored.reason == "processing_error"
    np.testing.assert_array_equal(errored.samples, noisy)

    monkeypatch.setattr(
        "mvi.noise_suppression.suppress_background_noise",
        lambda *_args, **_kwargs: np.full(noisy.shape, 1.5, dtype=np.float32),
    )
    clipped = enhance_audio(noisy, SAMPLE_RATE, enabled=True, noise_profile=profile)
    assert clipped.applied is False
    assert clipped.reason == "output_clipping"
    np.testing.assert_array_equal(clipped.samples, noisy)


def test_listen_applies_noise_suppression_before_whisper(monkeypatch):
    noisy, profile = make_signal()
    recording = mvi_audio.AudioRecording(
        samples=noisy,
        sample_rate=SAMPLE_RATE,
        duration_seconds=2.0,
        rms=float(np.sqrt(np.mean(noisy ** 2))),
        device_id=0,
    )
    monkeypatch.setattr(mvi_main, "record_utterance", lambda _cfg, _dev: recording)

    captured = {}

    class _FakeSTT:
        def transcribe(self, samples):
            captured["samples"] = samples
            return TranscriptionResult(
                text="book an appointment",
                language="en",
                language_probability=0.99,
                confidence=0.95,
                low_confidence=False,
                duration=2.0,
                device_used="cpu",
                compute_type_used="int8",
                segments_count=1,
            )

    cfg = MVIConfig(noise_suppression_enabled=True)
    result = mvi_main.listen(cfg, 0, _FakeSTT(), noise_profile=profile)

    assert result is not None
    assert result.text == "book an appointment"
    assert "samples" in captured
    assert captured["samples"].shape == noisy.shape
    assert captured["samples"].dtype == np.float32
    assert np.isfinite(captured["samples"]).all()
    assert not np.array_equal(captured["samples"], noisy)


def test_run_voice_session_calibrates_before_recording_when_enabled(monkeypatch):
    order = []
    noisy, profile = make_signal()

    def _fake_calibrate(_cfg, _dev):
        order.append("calibrate")
        return profile

    def _fake_listen(_cfg, _dev, _stt, *, noise_profile=None):
        order.append(("listen", noise_profile is not None))
        return TranscriptionResult(
            text="goodbye",
            language="en",
            language_probability=0.99,
            confidence=0.95,
            low_confidence=False,
            duration=1.0,
            device_used="cpu",
            compute_type_used="int8",
            segments_count=1,
        )

    class _FakeTTS:
        def start(self):
            pass

        def speak(self, _text, wait=True):
            pass

        def shutdown(self):
            pass

    monkeypatch.setattr(mvi_main, "calibrate_noise_profile", _fake_calibrate)
    monkeypatch.setattr(mvi_main, "listen", _fake_listen)

    cfg = MVIConfig(noise_suppression_enabled=True)
    mvi_main.run_voice_session(cfg, 0, stt=object(), tts=_FakeTTS())

    assert order == ["calibrate", ("listen", True)]
