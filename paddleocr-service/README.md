# MediCare Pro — Isolated Local PaddleOCR Staging Service (C12)

Binds **exclusively** to `127.0.0.1:8001` (CPU mode, isolated Python 3.11 venv).

## Endpoints
- `GET /health` → `{ "success": true, "status": "running", "engine_initialized": true }`
- `POST /ocr` → Requires `X-API-Key: <PADDLEOCR_API_TOKEN>`, multipart field `file` (`image/png`, `image/jpeg`, `image/webp`, `<= 15 MB`). Rejects missing/invalid key with HTTP `401`.

## Start (Staging / Local Testing Only)
```powershell
$env:PADDLEOCR_API_TOKEN = '<ephemeral-csprng-token>'
.\.venv\Scripts\python.exe app.py
```

*Never commit tokens or expose on `0.0.0.0`. Never logs raw OCR text or PHI.*
