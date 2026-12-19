# =============================================================================
# Medicare Pro — Backend Production Image
# Multi-stage build: install deps once, ship a slim, non-root runtime image.
# =============================================================================

# ---- deps stage -------------------------------------------------------------
FROM node:20-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---- runtime stage ------------------------------------------------------------
FROM node:20-bookworm-slim AS runtime

# tesseract.js downloads a wasm core + language traineddata at runtime;
# vips runtime libs are required by sharp's prebuilt binaries.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libvips42 ca-certificates dumb-init \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PORT=5000 \
    UPLOAD_DIR=/data/uploads

RUN addgroup --system --gid 1001 medcare \
    && adduser --system --uid 1001 --ingroup medcare --home /app medcare

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Writable storage roots baked into the image with the runtime UID/GID so the
# named volumes used by docker-compose are created with 1001:1001 ownership
# (a volume mounted at a path that does not exist in the image would be
# created root:root and the non-root process could not write to it).
# In Kubernetes both paths are mounted from PersistentVolumeClaims instead
# (uploads-pvc / private-prescription-uploads-pvc, fsGroup 1001), and
# PRIVATE_STORAGE_DIR must stay OUTSIDE /data/uploads.
# KNOWN GAP: `gs` (Ghostscript) is not installed, so scanned/image-only PDF
# page rendering in ocr.service.js is unavailable in this image — see
# MODULE_1_C11_DEPLOYMENT_READINESS_REPORT.md §4 (not changed offline because
# the Docker daemon is unavailable to verify the build).
RUN mkdir -p /data/uploads /data/private-prescription-uploads \
    && chown -R medcare:medcare /app /data

USER medcare

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.PORT||5000)+'/api/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "src/server.js"]
