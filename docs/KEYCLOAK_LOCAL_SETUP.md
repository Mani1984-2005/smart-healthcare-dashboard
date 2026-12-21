# Local Keycloak & Google OIDC Setup Guide (MediCare Pro)

Docker is not required. You can run Keycloak natively using Java (already detected on this machine) and the realm template in `scripts/keycloak/medicare-pro-realm.json`.

## 1. Download & Start Keycloak (Free / Open Source)
1. Download the official Keycloak ZIP/tarball (`>= 24.x`) from https://www.keycloak.org/downloads.
2. Extract it locally (e.g. `C:\tools\keycloak` or `/opt/keycloak` in WSL2).
3. Start Keycloak in dev mode importing the MediCare Pro realm:
   ```bash
   bin/kc.sh start-dev --http-port=8080 --import-realm
   ```
   *(Copy `scripts/keycloak/medicare-pro-realm.json` into Keycloak's `data/import/` directory before starting.)*

## 2. Configure Frontend & Backend Environment Variables (Local `.env`)
Never commit `.env` or secrets to Git. Set:

```env
# Frontend (Vite)
VITE_KEYCLOAK_URL=http://127.0.0.1:8080
VITE_KEYCLOAK_REALM=medicare-pro
VITE_KEYCLOAK_CLIENT_ID=medicare-web
VITE_KEYCLOAK_REDIRECT_URI=http://localhost:3000/auth/callback

# Backend (Express)
AUTH_ENABLED=true
KEYCLOAK_ISSUER=http://127.0.0.1:8080/realms/medicare-pro
KEYCLOAK_JWKS_URI=http://127.0.0.1:8080/realms/medicare-pro/protocol/openid-connect/certs
KEYCLOAK_AUDIENCE=medicare-web
```

## 3. Configure Google Identity Provider (Free)
1. Open Google Cloud Console -> **APIs & Services -> Credentials -> Create Credentials -> OAuth client ID** (Web application).
2. Add Authorized Redirect URI:
   `http://127.0.0.1:8080/realms/medicare-pro/broker/google/endpoint`
3. In Keycloak Admin Console (`http://127.0.0.1:8080`), open **Realm `medicare-pro` -> Identity Providers -> Google**:
   - Enable the provider.
   - Paste your Google Client ID and Client Secret.
   - Keep **Trust Email** disabled (`false`) unless verified by your IdP policy to prevent account takeover.
