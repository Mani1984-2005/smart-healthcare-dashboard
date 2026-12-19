"""
Isolated local PaddleOCR staging service for MediCare Pro (C12).

Binds strictly to 127.0.0.1:8001.
Implements the exact contract expected by:
  - backend/src/services/ocr.service.js
  - backend/tests/prescriptionUploads.live.test.js

Security properties:
  - Constant-time X-API-Key verification (hmac.compare_digest); fails closed.
  - Magic-byte + content-type + size limit (default 15 MB) validation.
  - PHI-safe logging: never logs raw OCR text, client filenames, or API tokens.
  - Bounded CPU inference via thread lock to prevent RAM/CPU oversubscription.
"""

from __future__ import annotations

import asyncio
import hmac
import io
import logging
import os
import threading
import time
from contextlib import asynccontextmanager
from typing import Any

import numpy as np
from fastapi import FastAPI, File, Header, HTTPException, UploadFile
from PIL import Image

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] paddleocr-service: %(message)s",
)
logger = logging.getLogger("paddleocr_service")

MAX_FILE_SIZE_BYTES = max(1, int(os.environ.get("MAX_FILE_SIZE_MB", "15"))) * 1024 * 1024
ALLOWED_CONTENT_TYPES = {"image/png", "image/jpeg", "image/webp"}
INFERENCE_LOCK = threading.Lock()

_ocr_engine: Any = None
_engine_initialized: bool = False
_engine_mode: str = "unknown"


def _detect_image_mime(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def _init_paddle_engine() -> tuple[Any, str]:
    # Prevent CPU thread oversubscription, disable telemetry checks, and
    # disable OneDNN/MKLDNN to avoid PaddlePaddle 3.3.x PIR attribute error on Windows CPU.
    os.environ.setdefault("DISABLE_MODEL_SOURCE_CHECK", "True")
    os.environ.setdefault("FLAGS_use_mkldnn", "0")
    from paddleocr import PaddleOCR
    import paddleocr

    major = 2
    try:
        major = int(str(paddleocr.__version__).split(".")[0])
    except Exception:
        major = 2

    if major >= 3:
        engine = PaddleOCR(
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            lang="en",
            device="cpu",
            enable_mkldnn=False,
        )
        return engine, "v3"
    engine = PaddleOCR(use_angle_cls=True, lang="en", show_log=False, use_gpu=False)
    return engine, "v2"


def _extract_lines_and_confidence(raw_result: Any, mode: str) -> tuple[list[str], list[float]]:
    lines: list[str] = []
    scores: list[float] = []

    if mode == "v3":
        if not raw_result:
            return lines, scores
        for item in raw_result:
            rec_texts = None
            rec_scores = None
            if isinstance(item, dict):
                rec_texts = item.get("rec_texts")
                rec_scores = item.get("rec_scores")
            elif hasattr(item, "get"):
                rec_texts = item.get("rec_texts")
                rec_scores = item.get("rec_scores")
            elif hasattr(item, "json") and isinstance(item.json, dict):
                res = item.json.get("res", {})
                rec_texts = res.get("rec_texts")
                rec_scores = res.get("rec_scores")
            if rec_texts:
                for idx, txt in enumerate(rec_texts):
                    cleaned = str(txt).strip()
                    if cleaned:
                        lines.append(cleaned)
                        if rec_scores is not None and idx < len(rec_scores):
                            scores.append(float(rec_scores[idx]))
        return lines, scores

    # PaddleOCR v2 output: [[ [box, (text, conf)], ... ]]
    if not raw_result:
        return lines, scores
    for page in raw_result:
        if not page:
            continue
        for entry in page:
            if not entry or len(entry) < 2:
                continue
            text_info = entry[1]
            if isinstance(text_info, (list, tuple)) and len(text_info) >= 2:
                cleaned = str(text_info[0]).strip()
                if cleaned:
                    lines.append(cleaned)
                    scores.append(float(text_info[1]))
    return lines, scores


def _run_ocr_sync(image_array: np.ndarray) -> dict[str, Any]:
    start = time.perf_counter()
    with INFERENCE_LOCK:
        if _engine_mode == "v3":
            raw = _ocr_engine.predict(image_array)
        else:
            raw = _ocr_engine.ocr(image_array, cls=True)
    duration_ms = int(round((time.perf_counter() - start) * 1000))

    lines, scores = _extract_lines_and_confidence(raw, _engine_mode)
    full_text = "\n".join(lines).strip()
    if scores:
        # PaddleOCR scores are in [0, 1]; convert to percentage (0, 100]
        avg_score = sum(scores) / len(scores)
        confidence = round(avg_score * 100.0 if avg_score <= 1.0 else avg_score, 2)
    else:
        confidence = 0.0

    logger.info(
        "OCR completed durationMs=%d lineCount=%d confidence=%.2f mode=%s",
        duration_ms,
        len(lines),
        confidence,
        _engine_mode,
    )
    return {
        "success": True,
        "text": full_text,
        "confidence": confidence,
        "line_count": len(lines),
        "duration_ms": duration_ms,
    }


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _ocr_engine, _engine_initialized, _engine_mode
    logger.info("Initializing PaddleOCR CPU engine (lang=en)...")
    _ocr_engine, _engine_mode = _init_paddle_engine()
    _engine_initialized = True
    logger.info("PaddleOCR engine ready (mode=%s)", _engine_mode)
    yield
    _ocr_engine = None
    _engine_initialized = False


app = FastAPI(title="MediCare Pro PaddleOCR Staging Service", lifespan=lifespan)


@app.get("/health")
async def health() -> dict[str, Any]:
    return {
        "success": _engine_initialized,
        "status": "running" if _engine_initialized else "initializing",
        "engine_initialized": _engine_initialized,
    }


def _verify_api_key(x_api_key: str | None) -> None:
    expected = (os.environ.get("PADDLEOCR_API_TOKEN") or "").strip()
    if not expected:
        raise HTTPException(
            status_code=503,
            detail="OCR service authentication token is not configured.",
        )
    if not x_api_key or not hmac.compare_digest(x_api_key.strip(), expected):
        raise HTTPException(status_code=401, detail="Unauthorized.")


@app.post("/ocr")
async def ocr_endpoint(
    file: UploadFile = File(...),
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
) -> dict[str, Any]:
    _verify_api_key(x_api_key)

    if not _engine_initialized or _ocr_engine is None:
        raise HTTPException(status_code=503, detail="OCR engine is not initialized.")

    data = await file.read(MAX_FILE_SIZE_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(data) > MAX_FILE_SIZE_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded file exceeds size limit.")

    detected_mime = _detect_image_mime(data)
    if detected_mime not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(status_code=415, detail="Unsupported image format.")

    declared_mime = (file.content_type or "").lower().split(";")[0].strip()
    if declared_mime and declared_mime in ALLOWED_CONTENT_TYPES and declared_mime != detected_mime:
        raise HTTPException(status_code=415, detail="Declared content type does not match file bytes.")

    try:
        with Image.open(io.BytesIO(data)) as img:
            rgb = img.convert("RGB")
            image_array = np.array(rgb)
    except Exception as exc:
        logger.warning("Failed to decode uploaded image: %s", type(exc).__name__)
        raise HTTPException(status_code=400, detail="Invalid image data.") from exc

    return await asyncio.to_thread(_run_ocr_sync, image_array)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app:app",
        host="127.0.0.1",
        port=8001,
        workers=1,
        log_level="info",
    )
