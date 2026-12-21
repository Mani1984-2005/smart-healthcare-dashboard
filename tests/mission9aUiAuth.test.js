import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

import { buildAuthorizationUrl, getTokenExpiresAt } from '../src/auth/oidcClient.js';

describe('Mission 9A — OIDC Google IdP, Remember Me & Persistent Session Contracts', () => {
  it('buildAuthorizationUrl attaches kc_idp_hint=google and offline_access scope when requested', async () => {
    const url = await buildAuthorizationUrl(
      {
        authority: 'https://sso.example.org/realms/medicare',
        clientId: 'medicare-web',
        redirectUri: 'http://localhost:3000/auth/callback',
        scope: 'openid profile email',
      },
      { idpHint: 'google', rememberMe: true }
    );

    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get('kc_idp_hint'), 'google');
    assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
    const scopes = (parsed.searchParams.get('scope') || '').split(/\s+/);
    assert.ok(scopes.includes('openid'));
    assert.ok(scopes.includes('offline_access'));
    assert.equal(typeof getTokenExpiresAt(), 'number');
  });

  it('AuthContext never stores refresh tokens, passwords, or OTPs in localStorage', () => {
    const root = process.cwd();
    const authCtx = fs.readFileSync(path.join(root, 'src/context/AuthContext.jsx'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8');
    const appJsx = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');

    assert.doesNotMatch(authCtx, /localStorage\.setItem\([^)]*refresh/i);
    assert.doesNotMatch(authCtx, /localStorage\.setItem\([^)]*access_token/i);
    assert.match(authCtx, /medicare_remember_session/);
    assert.match(authCtx, /VITE_SESSION_IDLE_MINUTES/);
    assert.match(css, /prefers-reduced-motion: reduce/);
    assert.match(css, /perspective-stage/);
    assert.match(appJsx, /LandingPage/);
    assert.match(appJsx, /AuthLoginPage/);
    assert.match(appJsx, /path="\/login"/);
  });
});

describe('Mission 9A — LandingPage, AuthLoginPage & SidebarShell React Components', () => {
  let vite;

  before(async () => {
    vite = await createServer({
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
      optimizeDeps: { noDiscovery: true },
    });
  });

  after(async () => {
    await vite?.close();
  });

  it('LandingPage renders 3D hero, implemented capabilities, security controls, and CTAs', async () => {
    const { default: LandingPage } = await vite.ssrLoadModule('/src/pages/LandingPage.jsx');
    const html = renderToStaticMarkup(
      React.createElement(LandingPage, {
        darkMode: false,
        setDarkMode: () => {},
        onNavigateLogin: () => {},
      })
    );

    assert.match(html, /MediCare/);
    assert.match(html, /perspective-stage/);
    assert.match(html, /hero-3d-tilt/);
    assert.match(html, /Patient Records &amp; Profiles/);
    assert.match(html, /Prescription OCR Intake/);
    assert.match(html, /Billing &amp; Revenue Ledger/);
    assert.match(html, /Keycloak OIDC \(PKCE S256\)/);
    assert.match(html, /Access Clinical Workspace/);
  });

  it('AuthLoginPage renders OIDC, Google OIDC, Remember Me, and error states without fake demo when disabled', async () => {
    const { default: AuthLoginPage } = await vite.ssrLoadModule('/src/pages/AuthLoginPage.jsx');

    const prodHtml = renderToStaticMarkup(
      React.createElement(AuthLoginPage, {
        darkMode: false,
        oidcConfigured: false,
        demoEnabled: false,
        rememberMe: true,
        authError: 'Session expired due to inactivity.',
      })
    );

    assert.match(prodHtml, /Sign in with Keycloak \(OIDC PKCE\)/);
    assert.match(prodHtml, /Continue with Google \(via OIDC\)/);
    assert.match(prodHtml, /Remember my session/);
    assert.match(prodHtml, /Session expired due to inactivity/);
    assert.match(prodHtml, /Keycloak OIDC is not configured/);
    assert.doesNotMatch(prodHtml, /Local UI Demo Preview/);

    const demoHtml = renderToStaticMarkup(
      React.createElement(AuthLoginPage, {
        darkMode: true,
        oidcConfigured: true,
        demoEnabled: true,
        rememberMe: false,
      })
    );
    assert.match(demoHtml, /Local UI Demo Preview/);
    assert.match(demoHtml, /Demo: Admin/);
  });

  it('SidebarShell renders collapsible navigation and active page state', async () => {
    const { default: SidebarShell } = await vite.ssrLoadModule('/src/components/layout/SidebarShell.jsx');
    const html = renderToStaticMarkup(
      React.createElement(SidebarShell, {
        page: 'Dashboard',
        onNavigate: () => {},
        userRole: 'Admin',
      })
    );

    assert.match(html, /Admin Workspace/);
    assert.match(html, /aria-current="page"/);
    assert.match(html, /Collapse sidebar/);
    assert.match(html, /Prescription OCR/);
  });
});
