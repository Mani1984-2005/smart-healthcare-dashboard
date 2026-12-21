import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

describe('Mission 9B — PWA PHI Safety & App Routing Contracts', () => {
  it('vite.config.js excludes /api/ routes from offline caching via NetworkOnly and navigateFallbackDenylist', () => {
    const root = process.cwd();
    const viteCfg = fs.readFileSync(path.join(root, 'vite.config.js'), 'utf8');
    assert.match(viteCfg, /navigateFallbackDenylist:\s*\[\s*\/\^\\\/api\\\/\/\s*\]/);
    assert.match(viteCfg, /handler:\s*["']NetworkOnly["']/);
  });

  it('App.jsx mounts /profile, /settings, and Breadcrumbs', () => {
    const root = process.cwd();
    const appJsx = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');
    assert.match(appJsx, /path="\/profile"/);
    assert.match(appJsx, /path="\/settings"/);
    assert.match(appJsx, /<Breadcrumbs/);
  });
});

describe('Mission 9B — UI Primitives, Mobile Sidebar, Profile & Settings Components', () => {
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

  it('renders ConfirmDialog, Pagination, Breadcrumbs, Tabs, and Drawer with accessible roles', async () => {
    const [
      { default: ConfirmDialog },
      { default: Pagination },
      { default: Breadcrumbs },
      { default: Tabs },
      { default: Drawer },
    ] = await Promise.all([
      vite.ssrLoadModule('/src/components/ui/ConfirmDialog.jsx'),
      vite.ssrLoadModule('/src/components/ui/Pagination.jsx'),
      vite.ssrLoadModule('/src/components/ui/Breadcrumbs.jsx'),
      vite.ssrLoadModule('/src/components/ui/Tabs.jsx'),
      vite.ssrLoadModule('/src/components/ui/Drawer.jsx'),
    ]);

    const dialogHtml = renderToStaticMarkup(
      React.createElement(ConfirmDialog, {
        open: true,
        title: 'Void Invoice?',
        description: 'Cannot be undone.',
        onConfirm: () => {},
        onCancel: () => {},
      })
    );
    assert.match(dialogHtml, /role="dialog"/);
    assert.match(dialogHtml, /aria-modal="true"/);
    assert.match(dialogHtml, /Void Invoice\?/);

    const pagHtml = renderToStaticMarkup(
      React.createElement(Pagination, { page: 2, totalPages: 5, total: 98, onPageChange: () => {} })
    );
    assert.match(pagHtml, /Page 2 of 5 \(98 total\)/);

    const bcHtml = renderToStaticMarkup(
      React.createElement(Breadcrumbs, { items: [{ label: 'MediCare Pro' }, { label: 'Billing' }] })
    );
    assert.match(bcHtml, /aria-label="Breadcrumb"/);
    assert.match(bcHtml, /Billing/);

    const tabsHtml = renderToStaticMarkup(
      React.createElement(Tabs, {
        tabs: [{ id: 'a', label: 'Tab A' }, { id: 'b', label: 'Tab B' }],
        activeTab: 'a',
        onChange: () => {},
      })
    );
    assert.match(tabsHtml, /role="tablist"/);
    assert.match(tabsHtml, /aria-selected="true"/);

    const drawerHtml = renderToStaticMarkup(
      React.createElement(Drawer, { open: true, title: 'Menu', onClose: () => {} }, 'Nav items')
    );
    assert.match(drawerHtml, /role="dialog"/);
    assert.match(drawerHtml, /Nav items/);
  });

  it('SidebarShell enforces role-scoped modules and renders mobile trigger + module search', async () => {
    const { default: SidebarShell } = await vite.ssrLoadModule('/src/components/layout/SidebarShell.jsx');

    const patientHtml = renderToStaticMarkup(
      React.createElement(SidebarShell, { page: 'Doctors', onNavigate: () => {}, userRole: 'Patient' })
    );
    assert.match(patientHtml, /Open workspace navigation/);
    assert.match(patientHtml, /Search navigation modules/);
    assert.match(patientHtml, /Doctors/);
    assert.match(patientHtml, /Profile/);
    assert.doesNotMatch(patientHtml, />Billing</);
    assert.doesNotMatch(patientHtml, />Staff</);
  });

  it('ProfilePage and SettingsPage render verified auth/tenant info and truthful unsupported notices', async () => {
    const [
      { AuthProvider },
      { default: ProfilePage },
      { default: SettingsPage },
    ] = await Promise.all([
      vite.ssrLoadModule('/src/context/AuthContext.jsx'),
      vite.ssrLoadModule('/src/pages/ProfilePage.jsx'),
      vite.ssrLoadModule('/src/pages/SettingsPage.jsx'),
    ]);

    const profileHtml = renderToStaticMarkup(
      React.createElement(AuthProvider, null, React.createElement(ProfilePage, { onLogout: () => {} }))
    );
    assert.match(profileHtml, /Account &amp; Clinical Profile/);
    assert.match(profileHtml, /Verified RBAC &amp; Tenant Binding/);
    assert.match(profileHtml, /Hospital Tenant ID/);

    const settingsHtml = renderToStaticMarkup(
      React.createElement(
        AuthProvider,
        null,
        React.createElement(SettingsPage, { darkMode: false, setDarkMode: () => {}, onLogout: () => {} })
      )
    );
    assert.match(settingsHtml, /Application Settings/);
    assert.match(settingsHtml, /Remember my session/);
    assert.match(settingsHtml, /Hospital Profile &amp; Notification Channels Unavailable/);
  });
});
