# MediCare Pro — Isolated Local PaddleOCR Staging Service (C12)

Binds **exclusively** to `127.0.0.1:8001` (CPU mode, isolated Python 3.11 venv).

## Endpoints
- `GET /health` → `{ "success": true, "status": "running", "engine_initialized": true }`
- `POST /ocr` → Requires `X-API-Key: <PADDLEOCR_API_TOKEN>`, multipart field `file` (`image/png`, `image/jpeg`, `image/webp`, `<= 15 MB`). Rejects missing/invalid key with HTTP `401`.

## Python 3.11 Environment Setup (CPU)
```powershell
cd paddleocr-service
uv venv .venv --python 3.11 --seed
uv pip install --python .\.venv\Scripts\python.exe -r requirements.txt
```

## Start (Staging / Local Testing Only)
```powershell
$env:PADDLEOCR_API_TOKEN = '<ephemeral-csprng-token>'
.\.venv\Scripts\python.exe app.py
```

## Running the 4 Live OCR Integration Tests
In a second terminal (with `paddleocr-service` running on `127.0.0.1:8001`):
```powershell
cd backend
$env:PADDLEOCR_URL = 'http://127.0.0.1:8001'
$env:PADDLEOCR_API_TOKEN = '<same-ephemeral-csprng-token>'
npm.cmd run test:live
```

*Never commit tokens or expose on `0.0.0.0`. Never logs raw OCR text or PHI.*
