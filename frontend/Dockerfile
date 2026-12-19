# =============================================================================
# Medicare Pro — Frontend Production Image
# Stage 1: build static assets with Vite
# Stage 2: serve via nginx (small, cache-friendly, non-root)
# =============================================================================

FROM node:20-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund

COPY . .

# Vite reads VITE_* vars at build time — passed in as build args so a single
# image can be produced per environment by CI (see .github/workflows/ci-cd.yml).
ARG VITE_API_BASE_URL=/api
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
#
# Frontend OIDC/demo configuration is also injected as build args so the local
# `.env` never has to sit inside the build context (/.dockerignore now excludes
# it — it holds PGPASSWORD/JWT_SECRET and used to be swept into `COPY . .`).
# The values are public (they are embedded in the JS bundle by design); empty
# defaults reproduce exactly what CI builds produce today, where no .env exists.
# docker-compose.yml forwards these from the host .env (compose interpolation).
ARG VITE_KEYCLOAK_URL=
ARG VITE_KEYCLOAK_REALM=
ARG VITE_KEYCLOAK_CLIENT_ID=
ARG VITE_KEYCLOAK_REDIRECT_URI=
ARG VITE_ENABLE_LOCAL_DEMO=
ENV VITE_KEYCLOAK_URL=${VITE_KEYCLOAK_URL} \
    VITE_KEYCLOAK_REALM=${VITE_KEYCLOAK_REALM} \
    VITE_KEYCLOAK_CLIENT_ID=${VITE_KEYCLOAK_CLIENT_ID} \
    VITE_KEYCLOAK_REDIRECT_URI=${VITE_KEYCLOAK_REDIRECT_URI} \
    VITE_ENABLE_LOCAL_DEMO=${VITE_ENABLE_LOCAL_DEMO}
RUN npm run build

# ---- runtime stage ------------------------------------------------------------
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime

COPY --chown=nginx:nginx nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build --chown=nginx:nginx /app/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1

CMD ["nginx", "-g", "daemon off;"]
