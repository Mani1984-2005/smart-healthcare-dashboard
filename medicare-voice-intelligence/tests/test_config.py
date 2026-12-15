"""Unit tests for mvi.config."""

from pathlib import Path

import pytest

from mvi.config import ConfigurationError, MVIConfig, load_config


def test_default_config_is_valid() -> None:
    config = MVIConfig()
    assert config.sample_rate == 16000
    assert config.record_seconds == 8
    assert config.channels == 1
    assert config.whisper_model_name == "small"
    assert config.whisper_device == "cuda"
    assert config.whisper_compute_type == "float16"
    assert config.whisper_language is None
    assert config.whisper_vad_filter is True


def test_load_config_env_overrides() -> None:
    config = load_config(
        {
            "MVI_SAMPLE_RATE": "16000",
            "MVI_RECORD_SECONDS": "5",
            "MVI_WHISPER_DEVICE": "CPU",
            "MVI_WHISPER_COMPUTE_TYPE": "int8",
            "MVI_WHISPER_VAD_FILTER": "false",
            "MVI_MIC_DEVICE_ID": "14",
        }
    )
    assert config.record_seconds == 5
    assert config.whisper_device == "cpu"
    assert config.whisper_compute_type == "int8"
    assert config.whisper_vad_filter is False
    assert config.mic_device_id == 14


@pytest.mark.parametrize(
    ("env", "expected_fragment"),
    [
        ({"MVI_SAMPLE_RATE": "not_an_int"}, "Invalid integer for MVI_SAMPLE_RATE"),
        ({"MVI_SAMPLE_RATE": "0"}, "sample_rate must be positive"),
        ({"MVI_RECORD_SECONDS": "-3"}, "record_seconds must be positive"),
        ({"MVI_RMS_THRESHOLD": "bad"}, "Invalid number for MVI_RMS_THRESHOLD"),
        ({"MVI_WHISPER_VAD_FILTER": "maybe"}, "Invalid boolean for MVI_WHISPER_VAD_FILTER"),
        ({"MVI_WHISPER_DEVICE": "tpu"}, "Unsupported whisper_device"),
        ({"MVI_WHISPER_COMPUTE_TYPE": "bfloat16"}, "Unsupported whisper_compute_type"),
        ({"MVI_MIC_DEVICE_ID": "-1"}, "mic_device_id must be >= 0"),
        ({"MVI_MIC_KEYWORD": "   "}, "mic_keyword must be a non-empty string"),
    ],
)
def test_invalid_config_raises_clear_error(
    env: dict[str, str], expected_fragment: str
) -> None:
    with pytest.raises(ConfigurationError, match=expected_fragment):
        load_config(env)
def test_noise_suppression_is_disabled_by_default() -> None:
    config = load_config({})
    assert config.noise_suppression_enabled is False


def test_noise_suppression_can_be_enabled_from_env() -> None:
    config = load_config({"MVI_NOISE_SUPPRESSION": "true"})
    assert config.noise_suppression_enabled is True


def test_state_db_path_resolves_relative_against_base_dir(tmp_path: Path) -> None:
    rel_cfg = load_config({"MVI_STATE_DB_PATH": "data/mvi_state.sqlite3"})
    assert rel_cfg.state_db_path == (rel_cfg.base_dir / "data/mvi_state.sqlite3")

    abs_target = (tmp_path / "custom.sqlite3").resolve()
    abs_cfg = load_config({"MVI_STATE_DB_PATH": str(abs_target)})
    assert abs_cfg.state_db_path == abs_target