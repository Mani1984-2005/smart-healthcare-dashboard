import { createContext, useContext, useEffect, useState, useCallback } from "react";
import { getAccessToken } from "../api/client";
import {
  buildLogoutUrl,
  clearOidcSession,
  getOidcConfig,
  getTokenExpiresAt,
  handleOidcCallback,
  isLocalDemoEnabled,
  isOidcConfigured,
  refreshOidcSession,
  startOidcLogin,
} from "../auth/oidcClient";

const AuthContext = createContext();
const REMEMBER_KEY = "medicare_remember_session";
const DEFAULT_IDLE_MINUTES = 15;

function readRememberPref() {
  try {
    return localStorage.getItem(REMEMBER_KEY) === "true";
  } catch {
    return false;
  }
}

function getIdleTimeoutMs() {
  const env = typeof import.meta !== "undefined" && import.meta.env ? import.meta.env : {};
  const mins = Number(env.VITE_SESSION_IDLE_MINUTES || DEFAULT_IDLE_MINUTES);
  return Number.isFinite(mins) && mins > 0 ? mins * 60 * 1000 : DEFAULT_IDLE_MINUTES * 60 * 1000;
}

export function AuthProvider({ children }) {
  const demoEnabled = isLocalDemoEnabled();
  const oidcConfigured = isOidcConfigured();

  const [rememberMe, setRememberMeState] = useState(readRememberPref);
  const [user, setUser] = useState(() => {
    if (!demoEnabled) return null;
    try {
      const saved = localStorage.getItem("medicare_auth_user");
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [authMode, setAuthMode] = useState(() => (user ? "demo" : "unauthenticated"));
  const [authError, setAuthError] = useState("");
  const [loading, setLoading] = useState(true);

  const setRememberMe = useCallback((nextVal) => {
    const boolVal = Boolean(nextVal);
    setRememberMeState(boolVal);
    try {
      localStorage.setItem(REMEMBER_KEY, String(boolVal));
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    let active = true;

    const initAuth = async () => {
      if (
        typeof window !== "undefined" &&
        window.location.pathname === "/auth/callback" &&
        window.location.search.includes("code=")
      ) {
        try {
          const oidcUser = await handleOidcCallback(window.location.href, getOidcConfig());
          if (active) {
            setUser(oidcUser);
            setAuthMode("oidc");
            setAuthError("");
            setLoading(false);
          }
          return;
        } catch (err) {
          if (active) {
            clearOidcSession();
            setUser(null);
            setAuthMode("unauthenticated");
            setAuthError(err?.message || "Keycloak OIDC sign-in failed.");
            setLoading(false);
          }
          return;
        }
      }

      if (!demoEnabled) {
        setLoading(false);
        return;
      }

      try {
        const [{ onAuthStateChanged }, { auth }] = await Promise.all([
          import("firebase/auth"),
          import("../firebase"),
        ]);
        if (!active) return;
        onAuthStateChanged(auth, (firebaseUser) => {
          if (!active) return;
          if (firebaseUser) {
            const u = {
              uid: firebaseUser.uid,
              name: firebaseUser.displayName,
              email: firebaseUser.email,
              photo: firebaseUser.photoURL,
              authMode: "demo",
            };
            setUser(u);
            setAuthMode("demo");
            localStorage.setItem("medicare_auth_user", JSON.stringify(u));
          }
          setLoading(false);
        });
      } catch (e) {
        console.warn("[Auth] Firebase demo listener error:", e);
        if (active) setLoading(false);
      }
    };

    initAuth();
    return () => {
      active = false;
    };
  }, [demoEnabled]);

  const logout = useCallback(async () => {
    const wasOidc = authMode === "oidc" && oidcConfigured;
    const logoutUrl = wasOidc ? buildLogoutUrl(getOidcConfig()) : null;
    clearOidcSession();
    if (authMode === "demo") {
      try {
        const [{ signOut }, { auth }] = await Promise.all([
          import("firebase/auth"),
          import("../firebase"),
        ]);
        await signOut(auth);
      } catch {
        // ignore
      }
    }
    setUser(null);
    setAuthMode("unauthenticated");
    setAuthError("");
    localStorage.removeItem("medicare_auth_user");
    localStorage.removeItem("role");
    if (logoutUrl && typeof window !== "undefined") {
      window.location.assign(logoutUrl);
    }
  }, [authMode, oidcConfigured]);

  // Proactive silent refresh before short-lived access token expires (in-memory only)
  useEffect(() => {
    if (authMode !== "oidc" || !oidcConfigured || !rememberMe) return undefined;
    const expiresAt = getTokenExpiresAt();
    if (!expiresAt) return undefined;
    const refreshInMs = Math.max(5_000, expiresAt - Date.now() - 30_000);
    const timer = setTimeout(async () => {
      const ok = await refreshOidcSession(getOidcConfig());
      if (!ok) {
        setAuthError("Session expired or revoked. Please sign in again.");
        logout();
      }
    }, refreshInMs);
    return () => clearTimeout(timer);
  }, [authMode, oidcConfigured, rememberMe, user, logout]);

  // Healthcare inactivity lock / session timeout
  useEffect(() => {
    if (!user || typeof window === "undefined") return undefined;
    const timeoutMs = getIdleTimeoutMs();
    let timer = setTimeout(() => {
      setAuthError("Session locked due to inactivity. Please sign in again.");
      logout();
    }, timeoutMs);

    const resetTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        setAuthError("Session locked due to inactivity. Please sign in again.");
        logout();
      }, timeoutMs);
    };

    const events = ["pointerdown", "keydown", "scroll"];
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));
    return () => {
      clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [user, logout]);

  const loginWithOidc = async (options = {}) => {
    setAuthError("");
    if (!oidcConfigured) {
      setAuthError(
        "Keycloak OIDC is not configured. Set VITE_KEYCLOAK_URL, VITE_KEYCLOAK_REALM, and VITE_KEYCLOAK_CLIENT_ID."
      );
      return;
    }
    await startOidcLogin(getOidcConfig(), {
      rememberMe: options.rememberMe ?? rememberMe,
      ...(options.idpHint ? { idpHint: options.idpHint } : {}),
    });
  };

  const loginWithGoogle = async () => {
    setAuthError("");
    if (!oidcConfigured) {
      setAuthError(
        "Google Sign-In requires Keycloak OIDC with a configured Google Identity Provider (VITE_KEYCLOAK_URL / VITE_KEYCLOAK_REALM / VITE_KEYCLOAK_CLIENT_ID)."
      );
      return;
    }
    await startOidcLogin(getOidcConfig(), { idpHint: "google", rememberMe });
  };

  const loginAsGuest = (role = "Admin") => {
    if (!demoEnabled) {
      setAuthError("Local demo/guest login is disabled. Sign in with Keycloak OIDC.");
      return null;
    }
    clearOidcSession();
    const guestUser = {
      uid: `demo-${role.toLowerCase()}-${Date.now().toString(36)}`,
      name: `Demo ${role}`,
      email: `${role.toLowerCase()}@medicarepro.local`,
      role,
      authMode: "demo",
    };
    setUser(guestUser);
    setAuthMode("demo");
    localStorage.setItem("medicare_auth_user", JSON.stringify(guestUser));
    localStorage.setItem("role", role);
    return guestUser;
  };

  const isBackendAuthenticated = authMode === "oidc" && Boolean(getAccessToken());

  return (
    <AuthContext.Provider
      value={{
        user,
        setUser,
        logout,
        loginAsGuest,
        loginWithOidc,
        loginWithGoogle,
        refreshOidcSession,
        rememberMe,
        setRememberMe,
        authMode,
        authError,
        isBackendAuthenticated,
        oidcConfigured,
        demoEnabled,
        loading,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
