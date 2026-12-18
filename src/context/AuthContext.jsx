import { createContext, useContext, useEffect, useState } from "react";
import { getAccessToken } from "../api/client";
import {
  buildLogoutUrl,
  clearOidcSession,
  getOidcConfig,
  handleOidcCallback,
  isLocalDemoEnabled,
  isOidcConfigured,
  refreshOidcSession,
  startOidcLogin,
} from "../auth/oidcClient";

const AuthContext = createContext();

export function AuthProvider({ children }) {
  const demoEnabled = isLocalDemoEnabled();
  const oidcConfigured = isOidcConfigured();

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

  const loginWithOidc = async () => {
    setAuthError("");
    if (!oidcConfigured) {
      setAuthError(
        "Keycloak OIDC is not configured. Set VITE_KEYCLOAK_URL, VITE_KEYCLOAK_REALM, and VITE_KEYCLOAK_CLIENT_ID."
      );
      return;
    }
    await startOidcLogin(getOidcConfig());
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

  const logout = async () => {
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
        refreshOidcSession,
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
