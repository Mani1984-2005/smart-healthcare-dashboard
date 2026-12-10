"""CLI entry point and full voice pipeline orchestration for MediCare Voice Intelligence."""

from __future__ import annotations

import sounddevice as sd

from mvi.audio import AudioCaptureError, AudioDeviceError, record_utterance, select_microphone
from mvi.config import ConfigurationError, MVIConfig, load_config
from mvi.dialogue_manager import DialogueManager
from mvi.stt import STTService, TranscriptionResult
from mvi.tts import TTSService


def find_microphone(config: MVIConfig) -> int:
    """Detect and verify the best compatible microphone device."""
    candidate = select_microphone(config)
    print(
        f"\nSelected microphone [{candidate.index}]: {candidate.name} "
        f"({candidate.hostapi_name}, {int(candidate.default_samplerate)} Hz)"
    )
    return candidate.index


def load_whisper_model(config: MVIConfig) -> STTService:
    """Initialize the multilingual Whisper STT service with GPU/CPU fallback."""
    print(
        f"\nLoading Faster-Whisper ({config.whisper_model_name}) "
        f"on {config.whisper_device} ({config.whisper_compute_type})..."
    )
    service = STTService(config)
    service.load()
    print(
        f"Whisper model ready on {service.device_used} "
        f"({service.compute_type_used})!"
    )
    return service


def listen(config: MVIConfig, mic_device_id: int, stt: STTService) -> TranscriptionResult | None:
    """Record a VAD-segmented utterance and transcribe it with language metadata."""
    print(
        f"\nMVI: Listening (timeout {config.listen_timeout_seconds:.0f}s, "
        f"max {config.max_record_seconds:.0f}s). Speak now..."
    )
    try:
        recording = record_utterance(config, mic_device_id)
    except AudioCaptureError as error:
        print(f"MVI: {error}")
        return None

    if recording is None:
        return None

    print(
        f"MVI: Processing {recording.duration_seconds:.1f}s of audio "
        f"(RMS={recording.rms:.4f})..."
    )
    return stt.transcribe(recording.samples)


def run_voice_session(
    config: MVIConfig,
    mic_device_id: int,
    stt: STTService,
    tts: TTSService | None = None,
    dialogue: DialogueManager | None = None,
) -> None:
    """Run the continuous voice conversation loop (Mic -> STT -> NLU/Dialogue -> TTS)."""
    active_tts = tts if tts is not None else TTSService(config)
    active_dialogue = dialogue if dialogue is not None else DialogueManager()
    active_tts.start()

    print("\n" + "=" * 60)
    print("MVI VOICE SESSION STARTED")
    print("Say 'exit', 'quit', or 'goodbye' to end.")
    print("=" * 60)

    try:
        while True:
            transcription = listen(config, mic_device_id, stt)

            if transcription is None or not transcription.text:
                prompt = "I couldn't hear you clearly. Please try again."
                print(f"MVI: {prompt}")
                active_tts.speak(prompt, wait=True)
                continue

            print(
                f"\nYou ({transcription.language}, "
                f"lang_prob={transcription.language_probability:.2f}, "
                f"conf={transcription.confidence:.2f}): {transcription.text}"
            )

            turn = active_dialogue.process_turn(
                transcription.text,
                low_confidence=transcription.low_confidence,
            )

            print("\nDetected intent:", turn.intent)
            if turn.entities:
                print("Entities:", turn.entities)
            print("MVI:", turn.response)

            active_tts.speak(turn.response, wait=True)

            if turn.should_exit:
                print("\nMVI: Voice session ended. Goodbye!")
                break

    except KeyboardInterrupt:
        print("\nMVI: Session ended by user.")
    except Exception as error:
        print("\nMVI Runtime Error:", error)
    finally:
        active_tts.shutdown()


def main(config: MVIConfig | None = None) -> int:
    """Application entry point for MediCare Voice Intelligence."""
    print("=" * 60)
    print("          MEDICARE VOICE INTELLIGENCE")
    print("=" * 60)

    try:
        active_config = config if config is not None else load_config()
        mic_device_id = find_microphone(active_config)
        stt = load_whisper_model(active_config)
        tts = TTSService(active_config)
    except ConfigurationError as error:
        print(f"\nMVI Configuration Error: {error}")
        return 1
    except (AudioDeviceError, Exception) as error:
        print(f"\nMVI Startup Error: {error}")
        return 1

    run_voice_session(active_config, mic_device_id, stt, tts=tts)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
