"""Authentication (RS256/JWKS & HS256), RBAC/tenant/patient authorization, and PHI-safe logging."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Any

import httpx
import jwt
from jwt.algorithms import RSAAlgorithm

from mvi.config import MVIConfig


STAFF_ROLES = frozenset(
    {
        "admin",
        "super_admin",
        "hospital_admin",
        "doctor",
        "nurse",
        "receptionist",
        "system",
    }
)

SENSITIVE_KEYS = frozenset(
    {
        "patient_name",
        "patientname",
        "full_name",
        "fullname",
        "name",
        "phone",
        "email",
        "address",
        "date_of_birth",
        "dob",
        "mrn",
        "raw_ocr_text",
        "diagnosis",
        "prescriptions",
        "lab_reports",
        "invoices",
        "authorization",
        "access_token",
        "token",
        "jwt_secret",
        "secret",
        "password",
        "transcript",
        "text",
        "response",
        "appointment_details",
    }
)

_JWT_PATTERN = re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b")
_BEARER_PATTERN = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._-]+\b")
_PHONE_PATTERN = re.compile(r"\b(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b")
_EMAIL_PATTERN = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_MRN_PATTERN = re.compile(r"\bMRN[-_ ]?\d+\b", re.IGNORECASE)


class AuthenticationError(Exception):
    """Raised when a Bearer token is missing, malformed, expired, or invalid (HTTP 401)."""


class AuthorizationError(Exception):
    """Raised when an authenticated principal lacks permission for a resource (HTTP 403)."""


@dataclass(frozen=True)
class AuthPrincipal:
    """Verified caller identity extracted from a validated JWT."""

    subject: str
    roles: frozenset[str] = field(default_factory=frozenset)
    patient_id: str | None = None
    tenant_id: str | None = None
    email: str | None = None
    auth_mode: str = "jwt"

    @property
    def is_staff(self) -> bool:
        return bool(self.roles & STAFF_ROLES)

    @property
    def is_patient(self) -> bool:
        return "patient" in self.roles and not self.is_staff


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def _extract_roles(payload: dict[str, Any]) -> frozenset[str]:
    roles: set[str] = set()
    realm_roles = (payload.get("realm_access") or {}).get("roles") or []
    for role in realm_roles:
        if isinstance(role, str) and role.strip():
            roles.add(role.strip().lower())

    resource_access = payload.get("resource_access") or {}
    if isinstance(resource_access, dict):
        for client_obj in resource_access.values():
            if isinstance(client_obj, dict):
                for role in client_obj.get("roles") or []:
                    if isinstance(role, str) and role.strip():
                        roles.add(role.strip().lower())

    direct_roles = payload.get("roles") or payload.get("role")
    if isinstance(direct_roles, str) and direct_roles.strip():
        roles.add(direct_roles.strip().lower())
    elif isinstance(direct_roles, list):
        for role in direct_roles:
            if isinstance(role, str) and role.strip():
                roles.add(role.strip().lower())

    return frozenset(roles)


def _principal_from_payload(payload: dict[str, Any], auth_mode: str) -> AuthPrincipal:
    subject = payload.get("sub")
    if not subject or not isinstance(subject, str):
        raise AuthenticationError("JWT missing required 'sub' claim.")

    roles = _extract_roles(payload)
    if not roles:
        raise AuthenticationError("JWT contains no authorized roles.")

    patient_id_raw = payload.get("patient_id") or payload.get("patientId")
    patient_id = (
        str(patient_id_raw).strip()
        if patient_id_raw is not None and str(patient_id_raw).strip()
        else None
    )
    tenant_id_raw = payload.get("tenant_id") or payload.get("tenantId")
    tenant_id = str(tenant_id_raw) if tenant_id_raw is not None else None

    return AuthPrincipal(
        subject=subject,
        roles=roles,
        patient_id=patient_id,
        tenant_id=tenant_id,
        email=payload.get("email"),
        auth_mode=auth_mode,
    )


class JWKSVerifier:
    """RS256 JWT verifier with JWKS caching, kid selection, and key-rotation refresh."""

    def __init__(
        self,
        jwks_uri: str,
        *,
        issuer: str | None = None,
        audience: str | None = None,
        cache_ttl_seconds: float = 600.0,
        timeout_seconds: float = 5.0,
    ) -> None:
        self.jwks_uri = jwks_uri
        self.issuer = issuer
        self.audience = audience
        self.cache_ttl_seconds = cache_ttl_seconds
        self.timeout_seconds = timeout_seconds
        self._keys_by_kid: dict[str, Any] = {}
        self._last_fetched: float = 0.0

    def _fetch_jwks(self) -> dict[str, Any]:
        try:
            resp = httpx.get(self.jwks_uri, timeout=self.timeout_seconds)
            resp.raise_for_status()
            data = resp.json()
        except Exception as exc:
            raise AuthenticationError(f"Unable to fetch JWKS from identity provider: {exc}") from exc

        keys = data.get("keys")
        if not isinstance(keys, list) or not keys:
            raise AuthenticationError("JWKS endpoint returned no signing keys.")

        parsed: dict[str, Any] = {}
        for jwk in keys:
            if isinstance(jwk, dict) and jwk.get("kty") == "RSA":
                kid = jwk.get("kid") or "_default"
                parsed[str(kid)] = RSAAlgorithm.from_jwk(json.dumps(jwk))
        if not parsed:
            raise AuthenticationError("JWKS endpoint contains no RSA signing keys.")

        self._keys_by_kid = parsed
        self._last_fetched = time.monotonic()
        return parsed

    def _get_signing_key(self, kid: str | None) -> Any:
        now = time.monotonic()
        stale = (now - self._last_fetched) > self.cache_ttl_seconds
        if not self._keys_by_kid or stale:
            self._fetch_jwks()

        if kid is not None:
            if kid not in self._keys_by_kid:
                # Key rotation: refresh JWKS once on unknown kid
                self._fetch_jwks()
            if kid not in self._keys_by_kid:
                raise AuthenticationError(f"Unknown JWKS key id (kid={kid!r}).")
            return self._keys_by_kid[kid]

        if len(self._keys_by_kid) == 1:
            return next(iter(self._keys_by_kid.values()))
        raise AuthenticationError("JWT header missing 'kid' for multi-key JWKS.")

    def verify(self, token: str) -> AuthPrincipal:
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError as exc:
            raise AuthenticationError("Malformed JWT header.") from exc

        if header.get("alg") != "RS256":
            raise AuthenticationError(
                f"Unsupported JWT algorithm {header.get('alg')!r}; RS256 is required."
            )

        signing_key = self._get_signing_key(header.get("kid"))
        try:
            payload = jwt.decode(
                token,
                key=signing_key,
                algorithms=["RS256"],
                issuer=self.issuer,
                audience=self.audience,
                options={
                    "require": ["exp", "sub"],
                    "verify_exp": True,
                    "verify_nbf": True,
                    "verify_iss": self.issuer is not None,
                    "verify_aud": self.audience is not None,
                },
            )
        except jwt.ExpiredSignatureError as exc:
            raise AuthenticationError("JWT has expired.") from exc
        except jwt.ImmatureSignatureError as exc:
            raise AuthenticationError("JWT is not yet valid (nbf).") from exc
        except jwt.InvalidIssuerError as exc:
            raise AuthenticationError("JWT issuer mismatch.") from exc
        except jwt.InvalidAudienceError as exc:
            raise AuthenticationError("JWT audience mismatch.") from exc
        except jwt.PyJWTError as exc:
            raise AuthenticationError(f"Invalid RS256 JWT: {exc}") from exc

        return _principal_from_payload(payload, auth_mode="rs256_jwks")


def verify_jwt_hs256(
    token: str,
    secret: str,
    issuer: str | None = None,
    audience: str | None = None,
    now: float | None = None,
) -> AuthPrincipal:
    """Validate an HS256 JWT signature, expiration, issuer, and audience per RFC 7519."""
    if not secret:
        raise AuthenticationError("JWT verification secret is not configured.")

    parts = token.split(".")
    if len(parts) != 3:
        raise AuthenticationError("Malformed JWT structure.")

    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        signature = _b64url_decode(sig_b64)
    except Exception as exc:
        raise AuthenticationError("Invalid JWT encoding.") from exc

    if header.get("alg") != "HS256":
        raise AuthenticationError(f"Unsupported JWT algorithm: {header.get('alg')!r}.")

    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    expected_sig = hmac.new(
        secret.encode("utf-8"), signing_input, hashlib.sha256
    ).digest()
    if not hmac.compare_digest(signature, expected_sig):
        raise AuthenticationError("Invalid JWT signature.")

    current_time = time.time() if now is None else now
    exp = payload.get("exp")
    if exp is None or not isinstance(exp, (int, float)):
        raise AuthenticationError("JWT missing required 'exp' claim.")
    if current_time >= float(exp):
        raise AuthenticationError("JWT has expired.")

    nbf = payload.get("nbf")
    if nbf is not None and current_time < float(nbf):
        raise AuthenticationError("JWT is not yet valid.")

    if issuer is not None and payload.get("iss") != issuer:
        raise AuthenticationError("JWT issuer mismatch.")

    if audience is not None:
        aud = payload.get("aud")
        aud_list = [aud] if isinstance(aud, str) else (aud if isinstance(aud, list) else [])
        if audience not in aud_list:
            raise AuthenticationError("JWT audience mismatch.")

    return _principal_from_payload(payload, auth_mode="hs256")


def authenticate_bearer_header(
    authorization_header: str | None,
    config: MVIConfig,
    now: float | None = None,
    jwks_verifier: JWKSVerifier | None = None,
) -> AuthPrincipal:
    """
    Authenticate an HTTP Authorization: Bearer <token> header.

    - When keycloak_jwks_uri (or jwks_verifier) is configured, RS256/JWKS is strictly
      enforced with NO silent fallback to HS256.
    - When running in production (config.is_production), RS256/JWKS is mandatory and
      HS256 fallback is strictly disabled even if jwt_secret is configured.
    """
    if not authorization_header:
        raise AuthenticationError("Missing Authorization header.")
    parts = authorization_header.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1].strip():
        raise AuthenticationError("Malformed Authorization header. Expected Bearer token.")

    token = parts[1].strip()
    if config.is_production and not config.keycloak_jwks_uri:
        raise AuthenticationError(
            "OIDC JWKS verification is required in production. Configure MVI_KEYCLOAK_JWKS_URI."
        )
    if jwks_verifier is not None:
        return jwks_verifier.verify(token)
    if config.keycloak_jwks_uri:
        verifier = JWKSVerifier(
            config.keycloak_jwks_uri,
            issuer=config.jwt_issuer,
            audience=config.jwt_audience,
        )
        return verifier.verify(token)

    return verify_jwt_hs256(
        token=token,
        secret=config.jwt_secret,
        issuer=config.jwt_issuer,
        audience=config.jwt_audience,
        now=now,
    )


def authorize_patient_access(
    principal: AuthPrincipal,
    requested_patient_id: str | None = None,
) -> str:
    """
    Enforce patient-level and RBAC authorization.

    - Staff roles may access the requested_patient_id (or their subject if omitted).
    - Patient roles may ONLY access their own verified principal.patient_id.
    """
    if principal.is_staff:
        return requested_patient_id or principal.patient_id or principal.subject

    if "patient" in principal.roles:
        if not principal.patient_id or not principal.patient_id.strip():
            raise AuthorizationError(
                "Forbidden: verified patient identity is required."
            )
        own_id = principal.patient_id.strip()
        if requested_patient_id and requested_patient_id != own_id:
            raise AuthorizationError(
                "Forbidden: patients cannot access or modify another patient's records."
            )
        return own_id

    raise AuthorizationError("Forbidden: insufficient role permissions.")


def authorize_tenant_access(
    principal: AuthPrincipal,
    requested_tenant_id: str | None = None,
) -> str | None:
    """Enforce tenant isolation when principal or request specifies a tenant_id."""
    if requested_tenant_id and principal.tenant_id and requested_tenant_id != principal.tenant_id:
        raise AuthorizationError(
            "Forbidden: cross-tenant access is not permitted."
        )
    return principal.tenant_id or requested_tenant_id


def redact_phi_text(message: str) -> str:
    """Redact Bearer tokens, JWTs, emails, phone numbers, and MRNs from log strings."""
    redacted = _BEARER_PATTERN.sub("Bearer [REDACTED_TOKEN]", message)
    redacted = _JWT_PATTERN.sub("[REDACTED_JWT]", redacted)
    redacted = _EMAIL_PATTERN.sub("[REDACTED_EMAIL]", redacted)
    redacted = _PHONE_PATTERN.sub("[REDACTED_PHONE]", redacted)
    redacted = _MRN_PATTERN.sub("[REDACTED_MRN]", redacted)
    return redacted


def redact_phi_dict(data: Any) -> Any:
    """Recursively sanitize sensitive keys and PHI/token strings in structured payloads."""
    if isinstance(data, dict):
        sanitized: dict[str, Any] = {}
        for k, v in data.items():
            if str(k).lower() in SENSITIVE_KEYS:
                sanitized[k] = "[REDACTED]"
            else:
                sanitized[k] = redact_phi_dict(v)
        return sanitized
    if isinstance(data, list):
        return [redact_phi_dict(item) for item in data]
    if isinstance(data, str):
        return redact_phi_text(data)
    return data


class PHISanitizingFilter(logging.Filter):
    """Logging filter that strips tokens and PHI patterns from log records."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = redact_phi_text(record.msg)
        if record.args:
            if isinstance(record.args, tuple):
                record.args = tuple(
                    redact_phi_text(a) if isinstance(a, str) else redact_phi_dict(a)
                    for a in record.args
                )
            elif isinstance(record.args, dict):
                record.args = redact_phi_dict(record.args)
        return True


def get_phi_safe_logger(name: str, level: str = "INFO") -> logging.Logger:
    """Return a logger configured with PHISanitizingFilter."""
    logger = logging.getLogger(name)
    logger.setLevel(getattr(logging, level.upper(), logging.INFO))
    if not any(isinstance(f, PHISanitizingFilter) for f in logger.filters):
        logger.addFilter(PHISanitizingFilter())
    if not logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(
            logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")
        )
        handler.addFilter(PHISanitizingFilter())
        logger.addHandler(handler)
    return logger
