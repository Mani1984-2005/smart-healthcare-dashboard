"""Unit tests for JWT verification, RBAC/patient authorization, and PHI redaction."""

from __future__ import annotations

import base64
import hashlib
import hmac
import http.server
import json
import logging
import threading
import time

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from mvi.config import MVIConfig
from mvi.security import (
    AuthenticationError,
    AuthorizationError,
    AuthPrincipal,
    JWKSVerifier,
    PHISanitizingFilter,
    authenticate_bearer_header,
    authorize_patient_access,
    authorize_tenant_access,
    redact_phi_dict,
    redact_phi_text,
    verify_jwt_hs256,
)


TEST_SECRET = "synthetic-unit-test-secret-key-only"


def mint_test_jwt(
    *,
    sub: str = "pat-101",
    roles: list[str] | None = None,
    aud: str | None = "medicare-pro-api",
    iss: str | None = None,
    exp_offset: int = 3600,
    patient_id: str | None = None,
    secret: str = TEST_SECRET,
) -> str:
    header = {"alg": "HS256", "typ": "JWT"}
    payload: dict = {
        "sub": sub,
        "exp": int(time.time()) + exp_offset,
        "realm_access": {"roles": roles if roles is not None else ["patient"]},
    }
    if aud is not None:
        payload["aud"] = aud
    if iss is not None:
        payload["iss"] = iss
    if patient_id is not None:
        payload["patient_id"] = patient_id

    def b64(obj: dict) -> str:
        raw = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")

    signing_input = f"{b64(header)}.{b64(payload)}".encode("ascii")
    sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).rstrip(b"=").decode("ascii")
    return f"{b64(header)}.{b64(payload)}.{sig_b64}"


def test_verify_valid_hs256_jwt() -> None:
    token = mint_test_jwt(sub="pat-101", roles=["patient"], patient_id="pat-101")
    principal = verify_jwt_hs256(token, TEST_SECRET, audience="medicare-pro-api")
    assert principal.subject == "pat-101"
    assert principal.patient_id == "pat-101"
    assert "patient" in principal.roles
    assert principal.is_patient is True


def test_verify_rejects_expired_and_tampered_tokens() -> None:
    expired = mint_test_jwt(exp_offset=-60)
    with pytest.raises(AuthenticationError, match="expired"):
        verify_jwt_hs256(expired, TEST_SECRET, audience="medicare-pro-api")

    tampered = mint_test_jwt(secret="wrong-secret")
    with pytest.raises(AuthenticationError, match="signature"):
        verify_jwt_hs256(tampered, TEST_SECRET, audience="medicare-pro-api")

    wrong_aud = mint_test_jwt(aud="other-api")
    with pytest.raises(AuthenticationError, match="audience"):
        verify_jwt_hs256(wrong_aud, TEST_SECRET, audience="medicare-pro-api")


def test_authenticate_bearer_header_rejects_missing_or_malformed() -> None:
    cfg = MVIConfig(jwt_secret=TEST_SECRET)
    with pytest.raises(AuthenticationError):
        authenticate_bearer_header(None, cfg)
    with pytest.raises(AuthenticationError):
        authenticate_bearer_header("Basic abc", cfg)


def test_patient_level_authorization_prevents_cross_patient_access() -> None:
    patient = AuthPrincipal(subject="pat-101", roles=frozenset({"patient"}), patient_id="101")
    assert authorize_patient_access(patient, None) == "101"
    assert authorize_patient_access(patient, "101") == "101"

    with pytest.raises(AuthorizationError, match="another patient"):
        authorize_patient_access(patient, "102")

    # Unmapped patient (no patient_id) must be rejected — never fall back to sub
    unmapped_patient = AuthPrincipal(subject="kc-uuid-999", roles=frozenset({"patient"}), patient_id=None)
    with pytest.raises(AuthorizationError, match="verified patient identity is required"):
        authorize_patient_access(unmapped_patient, None)
    with pytest.raises(AuthorizationError, match="verified patient identity is required"):
        authorize_patient_access(unmapped_patient, "kc-uuid-999")

    # JWT without patient_id claim must produce patient_id=None and fail authorization
    cfg = MVIConfig(jwt_secret=TEST_SECRET)
    unmapped_tok = mint_test_jwt(sub="kc-uuid-999", roles=["patient"], patient_id=None)
    unmapped_principal = authenticate_bearer_header(f"Bearer {unmapped_tok}", cfg)
    assert unmapped_principal.patient_id is None
    with pytest.raises(AuthorizationError, match="verified patient identity is required"):
        authorize_patient_access(unmapped_principal, None)

    doctor = AuthPrincipal(subject="doc-1", roles=frozenset({"doctor"}))
    assert authorize_patient_access(doctor, "102") == "102"
    admin = AuthPrincipal(subject="admin-1", roles=frozenset({"admin"}))
    assert authorize_patient_access(admin, "101") == "101"


def test_tenant_isolation_and_issuer_validation() -> None:
    tok = mint_test_jwt(sub="pat-101", iss="https://auth.wrong.local")
    with pytest.raises(AuthenticationError, match="issuer"):
        verify_jwt_hs256(
            tok, TEST_SECRET, issuer="https://auth.medicare.local", audience="medicare-pro-api"
        )

    p = AuthPrincipal(subject="pat-101", roles=frozenset({"patient"}), patient_id="pat-101", tenant_id="tenant-a")
    assert authorize_tenant_access(p, "tenant-a") == "tenant-a"
    with pytest.raises(AuthorizationError, match="cross-tenant"):
        authorize_tenant_access(p, "tenant-b")


def test_phi_redaction_and_logging_filter() -> None:
    token = mint_test_jwt()
    raw = f"Authorization: Bearer {token} email=jane.doe@example.com phone=555-123-4567 MRN-00421"
    cleaned = redact_phi_text(raw)
    assert token not in cleaned
    assert "jane.doe@example.com" not in cleaned
    assert "555-123-4567" not in cleaned
    assert "MRN-00421" not in cleaned

    sanitized = redact_phi_dict(
        {"patient_name": "Synthetic User", "status": "ok", "access_token": token}
    )
    assert sanitized["patient_name"] == "[REDACTED]"
    assert sanitized["access_token"] == "[REDACTED]"
    assert sanitized["status"] == "ok"

    record = logging.LogRecord("test", logging.INFO, "", 0, raw, (), None)
    assert PHISanitizingFilter().filter(record) is True
    assert token not in record.msg
    assert "555-123-4567" not in record.msg


def test_rs256_jwks_verification_kid_selection_rotation_and_no_hs256_fallback() -> None:
    key1 = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    key2 = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    jwk1 = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key1.public_key()))
    jwk1.update({"kid": "key-1", "use": "sig", "alg": "RS256"})
    jwk2 = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key2.public_key()))
    jwk2.update({"kid": "key-2", "use": "sig", "alg": "RS256"})

    active_keys = [jwk1]

    class JWKSHandler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            body = json.dumps({"keys": active_keys}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            return None

    server = http.server.HTTPServer(("127.0.0.1", 0), JWKSHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        jwks_url = f"http://127.0.0.1:{port}/certs"
        cfg = MVIConfig(
            keycloak_jwks_uri=jwks_url,
            jwt_issuer="https://keycloak.medicare.local/realms/medicare",
            jwt_audience="medicare-pro-api",
            jwt_secret=TEST_SECRET,
        )
        verifier = JWKSVerifier(
            jwks_url,
            issuer="https://keycloak.medicare.local/realms/medicare",
            audience="medicare-pro-api",
        )

        def sign_rs256(priv_key, kid: str, **claims) -> str:
            pem = priv_key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            )
            payload = {
                "sub": "pat-202",
                "iss": "https://keycloak.medicare.local/realms/medicare",
                "aud": "medicare-pro-api",
                "exp": int(time.time()) + 300,
                "realm_access": {"roles": ["patient"]},
                "tenant_id": "tenant-1",
                **claims,
            }
            return jwt.encode(payload, pem, algorithm="RS256", headers={"kid": kid})

        # 1. Valid RS256 with key-1
        tok1 = sign_rs256(key1, "key-1")
        p1 = authenticate_bearer_header(f"Bearer {tok1}", cfg, jwks_verifier=verifier)
        assert p1.subject == "pat-202"
        assert p1.tenant_id == "tenant-1"
        assert p1.auth_mode == "rs256_jwks"

        # 2. Key rotation: server rotates to key-2; verifier refreshes JWKS automatically
        active_keys.append(jwk2)
        tok2 = sign_rs256(key2, "key-2")
        p2 = authenticate_bearer_header(f"Bearer {tok2}", cfg, jwks_verifier=verifier)
        assert p2.subject == "pat-202"

        # 3. No silent HS256 fallback when JWKS is configured
        hs_tok = mint_test_jwt(
            sub="pat-202",
            iss="https://keycloak.medicare.local/realms/medicare",
            aud="medicare-pro-api",
        )
        with pytest.raises(AuthenticationError, match="RS256 is required"):
            authenticate_bearer_header(f"Bearer {hs_tok}", cfg, jwks_verifier=verifier)

        # 4. Expired, tampered, wrong issuer, wrong audience, unknown kid
        expired_rs = sign_rs256(key1, "key-1", exp=int(time.time()) - 10)
        with pytest.raises(AuthenticationError, match="expired"):
            verifier.verify(expired_rs)

        wrong_iss = sign_rs256(key1, "key-1", iss="https://evil.local")
        with pytest.raises(AuthenticationError, match="issuer"):
            verifier.verify(wrong_iss)

        wrong_aud = sign_rs256(key1, "key-1", aud="wrong-api")
        with pytest.raises(AuthenticationError, match="audience"):
            verifier.verify(wrong_aud)

        unknown_kid = sign_rs256(key1, "key-999")
        with pytest.raises(AuthenticationError, match="Unknown JWKS key id"):
            verifier.verify(unknown_kid)

        tampered = tok1[:-4] + "AAAA"
        with pytest.raises(AuthenticationError):
            verifier.verify(tampered)
    finally:
        server.shutdown()
        server.server_close()


def test_production_rejects_hs256_when_jwks_uri_missing() -> None:
    cfg = MVIConfig.from_env({"MVI_ENV": "production", "MVI_JWT_SECRET": TEST_SECRET})
    assert cfg.is_production is True
    hs_tok = mint_test_jwt(sub="pat-301")

    with pytest.raises(AuthenticationError, match="OIDC JWKS verification is required in production"):
        authenticate_bearer_header(f"Bearer {hs_tok}", cfg)


def test_production_environment_conflict_and_case_insensitivity() -> None:
    from mvi.config import ConfigurationError

    # MVI_ENV=development + NODE_ENV=production must fail safely
    with pytest.raises(ConfigurationError, match="Conflicting environment settings"):
        MVIConfig.from_env(
            {
                "MVI_ENV": "development",
                "NODE_ENV": "production",
                "MVI_JWT_SECRET": TEST_SECRET,
            }
        )

    # MVI_ENV=production + NODE_ENV=development must fail safely
    with pytest.raises(ConfigurationError, match="Conflicting environment settings"):
        MVIConfig.from_env(
            {
                "MVI_ENV": "PRODUCTION",
                "NODE_ENV": "development",
                "MVI_JWT_SECRET": TEST_SECRET,
            }
        )

    # Development + development preserves existing HS256 behavior
    cfg_dev = MVIConfig.from_env(
        {
            "MVI_ENV": "development",
            "NODE_ENV": "development",
            "MVI_JWT_SECRET": TEST_SECRET,
        }
    )
    assert cfg_dev.environment == "development"
    assert cfg_dev.is_production is False
    hs_tok = mint_test_jwt(sub="pat-302")
    principal = authenticate_bearer_header(f"Bearer {hs_tok}", cfg_dev)
    assert principal.subject == "pat-302"
    assert principal.auth_mode == "hs256"

    # NODE_ENV=production activates production enforcement when MVI_ENV is absent
    cfg_node_prod = MVIConfig.from_env(
        {
            "NODE_ENV": "PrOdUcTiOn",
            "MVI_JWT_SECRET": TEST_SECRET,
        }
    )
    assert cfg_node_prod.is_production is True
    with pytest.raises(AuthenticationError, match="OIDC JWKS verification is required in production"):
        authenticate_bearer_header(f"Bearer {hs_tok}", cfg_node_prod)


def test_production_with_jwks_accepts_rs256_and_rejects_hs256_and_unavailable_jwks() -> None:
    from http.server import BaseHTTPRequestHandler, HTTPServer
    import threading
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    import jwt

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    jwk["kid"] = "prod-key-1"
    jwk["use"] = "sig"
    jwk["alg"] = "RS256"

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            body = json.dumps({"keys": [jwk]}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            return

    server = HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        cfg = MVIConfig.from_env(
            {
                "NODE_ENV": "production",
                "MVI_JWT_SECRET": TEST_SECRET,
                "MVI_JWT_ISSUER": "https://keycloak.medicare.local/realms/medicare",
                "MVI_JWT_AUDIENCE": "medicare-pro-api",
                "MVI_KEYCLOAK_JWKS_URI": f"http://127.0.0.1:{port}/jwks",
            }
        )
        pem = key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
        rs_tok = jwt.encode(
            {
                "sub": "pat-303",
                "iss": "https://keycloak.medicare.local/realms/medicare",
                "aud": "medicare-pro-api",
                "exp": int(time.time()) + 300,
                "realm_access": {"roles": ["patient"]},
            },
            pem,
            algorithm="RS256",
            headers={"kid": "prod-key-1"},
        )
        principal = authenticate_bearer_header(f"Bearer {rs_tok}", cfg)
        assert principal.subject == "pat-303"
        assert principal.auth_mode == "rs256_jwks"

        hs_tok = mint_test_jwt(
            sub="pat-303",
            iss="https://keycloak.medicare.local/realms/medicare",
            aud="medicare-pro-api",
        )
        with pytest.raises(AuthenticationError, match="RS256 is required"):
            authenticate_bearer_header(f"Bearer {hs_tok}", cfg)

        # Missing JWKS URI in production rejects even when jwks_verifier is injected
        cfg_missing_uri = MVIConfig.from_env(
            {
                "MVI_ENV": "production",
                "MVI_JWT_SECRET": TEST_SECRET,
            }
        )
        injected_verifier = JWKSVerifier(
            f"http://127.0.0.1:{port}/jwks",
            issuer="https://keycloak.medicare.local/realms/medicare",
            audience="medicare-pro-api",
        )
        with pytest.raises(AuthenticationError, match="OIDC JWKS verification is required in production"):
            authenticate_bearer_header(
                f"Bearer {rs_tok}", cfg_missing_uri, jwks_verifier=injected_verifier
            )
    finally:
        server.shutdown()
        server.server_close()

    # Unavailable JWKS verifier fails closed in production
    cfg_down = MVIConfig.from_env(
        {
            "MVI_ENV": "production",
            "MVI_JWT_SECRET": TEST_SECRET,
            "MVI_KEYCLOAK_JWKS_URI": f"http://127.0.0.1:{port}/jwks",
        }
    )
    with pytest.raises(AuthenticationError, match="Unable to fetch JWKS"):
        authenticate_bearer_header(f"Bearer {rs_tok}", cfg_down)
