function serializeForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
}

export function renderDashboardHtml(initialPrincipal: unknown = null, initialLoginError?: string): string {
  const initialPrincipalJson = serializeForHtmlScript(initialPrincipal)
  const initialLoginErrorJson = serializeForHtmlScript(initialLoginError ?? '')

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>modelbank dashboard</title>
    <style>
      :root {
        color-scheme: light;
        --panel: rgba(255, 250, 242, 0.9);
        --panel-soft: rgba(255, 255, 255, 0.55);
        --ink: #1f1d1a;
        --muted: #6e665a;
        --accent: #c75c2d;
        --accent-soft: rgba(199, 92, 45, 0.12);
        --line: rgba(64, 43, 24, 0.12);
        --good: #28745d;
        --bad: #a4392f;
        --warn: #9b6b18;
        --shadow: 0 20px 60px rgba(60, 34, 19, 0.12);
      }

      * { box-sizing: border-box; }

      body {
        margin: 0;
        min-height: 100vh;
        font-family: "Aptos", "Trebuchet MS", "Segoe UI", sans-serif;
        color: var(--ink);
        background:
          radial-gradient(circle at top left, rgba(255, 255, 255, 0.6), transparent 32%),
          radial-gradient(circle at right 10%, rgba(199, 92, 45, 0.16), transparent 22%),
          linear-gradient(160deg, #f7f2ea 0%, #efe5d4 100%);
      }

      button, input, select, textarea { font: inherit; }

      button {
        cursor: pointer;
        border-radius: 999px;
        padding: 11px 16px;
        border: 1px solid transparent;
        background: var(--ink);
        color: #fff8f1;
      }

      button.secondary {
        background: transparent;
        color: var(--ink);
        border-color: var(--line);
      }

      button.ghost {
        background: rgba(255, 255, 255, 0.5);
        color: var(--ink);
        border-color: rgba(64, 43, 24, 0.08);
      }

      button.danger {
        background: rgba(164, 57, 47, 0.12);
        color: var(--bad);
        border-color: rgba(164, 57, 47, 0.16);
      }

      button:disabled { opacity: 0.6; cursor: wait; }

      input, select, textarea {
        width: 100%;
        padding: 12px 14px;
        border-radius: 14px;
        border: 1px solid rgba(64, 43, 24, 0.12);
        background: #fffdf8;
        color: var(--ink);
      }

      textarea {
        min-height: 180px;
        resize: vertical;
        font: 13px/1.6 Consolas, "Cascadia Code", "SFMono-Regular", monospace;
      }

      pre {
        margin: 0;
        padding: 14px;
        overflow: auto;
        border-radius: 16px;
        background: rgba(31, 29, 26, 0.04);
        border: 1px solid rgba(64, 43, 24, 0.08);
        font: 12px/1.6 Consolas, "Cascadia Code", "SFMono-Regular", monospace;
        white-space: pre-wrap;
        word-break: break-word;
      }

      .hidden { display: none !important; }
      .eyebrow {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        padding: 6px 12px;
        border-radius: 999px;
        background: var(--accent-soft);
        color: var(--accent);
        font-size: 12px;
        letter-spacing: 0.08em;
        text-transform: uppercase;
      }

      h1, h2, h3 {
        margin: 0;
        font-family: Georgia, "Times New Roman", serif;
        letter-spacing: -0.02em;
      }

      h1 { margin-top: 16px; font-size: clamp(34px, 4vw, 52px); line-height: 0.95; }
      p { margin: 0; }
       .auth-shell { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 32px 16px; }
      .auth-grid { width: min(1120px, 100%); display: grid; grid-template-columns: minmax(320px, 460px) minmax(360px, 1fr); gap: 20px; align-items: stretch; }
      .auth-card, .auth-aside, .panel { background: var(--panel); backdrop-filter: blur(12px); border: 1px solid var(--line); border-radius: 24px; box-shadow: var(--shadow); }
      .auth-card, .auth-aside { padding: 28px; }
      .auth-card p, .auth-aside p { margin-top: 14px; color: var(--muted); line-height: 1.7; }
      .auth-aside { display: grid; gap: 16px; align-content: start; }
      .wizard-list, .guide-grid, .result-grid { display: grid; gap: 12px; }
      .wizard-step { padding: 14px; border-radius: 18px; background: var(--panel-soft); border: 1px solid rgba(64, 43, 24, 0.08); display: grid; gap: 8px; }
      .wizard-step.good { border-color: rgba(40, 116, 93, 0.2); }
      .wizard-step.warn { border-color: rgba(155, 107, 24, 0.2); }
      .wizard-step.bad { border-color: rgba(164, 57, 47, 0.2); }
      .status-pill, .badge { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 6px 10px; border-radius: 999px; background: rgba(31, 29, 26, 0.06); color: var(--muted); font-size: 12px; letter-spacing: 0.04em; text-transform: uppercase; }
      .badge-row, .capability-pills { display: flex; gap: 8px; flex-wrap: wrap; }
      .badge.good { background: rgba(40, 116, 93, 0.12); color: var(--good); }
      .badge.warn { background: rgba(155, 107, 24, 0.12); color: var(--warn); }
      .badge.bad { background: rgba(164, 57, 47, 0.12); color: var(--bad); }
      .capability-pills label { display: inline-flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 999px; background: rgba(255, 255, 255, 0.55); border: 1px solid rgba(64, 43, 24, 0.08); color: var(--ink); }
      .capability-pills input { width: auto; margin: 0; }
      .result-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      .test-output { min-height: 280px; }
      .code-meta { display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 10px; }
      .quick-link { background: rgba(255, 255, 255, 0.5); color: var(--ink); border-color: rgba(64, 43, 24, 0.08); }
      .auth-form, .compact-form, .stack, .list { display: grid; gap: 12px; }
      .auth-form { margin-top: 22px; }
      .field { display: grid; gap: 8px; }
      .field span, .subtle { color: var(--muted); font-size: 13px; }
      .shell { width: min(1380px, calc(100vw - 32px)); margin: 0 auto; padding: 28px 0 40px; }
      .session-banner { padding: 22px; display: flex; justify-content: space-between; align-items: flex-start; gap: 18px; }
      .session-summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 16px; }
      .metric-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
      .form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
      .top-actions, .tabs, .actions { display: flex; gap: 10px; flex-wrap: wrap; }
      .view, .view-grid { display: grid; gap: 18px; }
      .view-grid { grid-template-columns: repeat(12, minmax(0, 1fr)); }
      .panel { padding: 22px; min-width: 0; }
      .span-4 { grid-column: span 4; }
      .span-6 { grid-column: span 6; }
      .span-8 { grid-column: span 8; }
      .span-12 { grid-column: span 12; }
      .panel-header { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 16px; }
      .panel-header p { color: var(--muted); font-size: 13px; }
      .status-item, .metric-card, .stack-card, .diff-card { padding: 14px; border-radius: 18px; background: var(--panel-soft); border: 1px solid rgba(64, 43, 24, 0.08); min-width: 0; }
      .diff-card { display: grid; gap: 10px; padding: 16px; }
      .metric-card .value, .status-item .value, .stack-card .value { margin-top: 6px; font-size: 26px; font-weight: 700; }
      #models-path, #providers-path, #access-url {
        font-size: 14px;
        line-height: 1.45;
        font-weight: 600;
        font-family: Consolas, "Cascadia Code", "SFMono-Regular", monospace;
        overflow-wrap: anywhere;
        word-break: break-all;
      }
      .name { font-weight: 700; }
      .tab-button { background: rgba(255, 255, 255, 0.5); color: var(--ink); border-color: rgba(64, 43, 24, 0.08); }
      .tab-button.active { background: var(--ink); color: #fff8f1; }
      .flash { margin: 0 0 18px; padding: 14px 16px; border-radius: 18px; border: 1px solid rgba(64, 43, 24, 0.08); background: rgba(255, 255, 255, 0.55); color: var(--muted); min-height: 22px; }
      .flash.good { color: var(--good); }
      .flash.bad { color: var(--bad); }
      .flash.warn { color: var(--warn); }
      .split, .editor-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
      .history-layout, .users-layout { display: grid; gap: 16px; }
      .users-layout { grid-template-columns: minmax(220px, 300px) minmax(0, 1fr); align-items: start; }
      .user-key-layout { display: grid; grid-template-columns: minmax(300px, 1.1fr) minmax(240px, 0.9fr); gap: 16px; align-items: start; }
      .list-row { display: flex; justify-content: space-between; gap: 14px; align-items: flex-start; padding: 14px 0; border-bottom: 1px solid rgba(64, 43, 24, 0.08); }
      .list-row:last-child { border-bottom: 0; }
      .list-row.selected { margin: 0 -12px; padding: 14px 12px; border-radius: 16px; background: rgba(199, 92, 45, 0.08); border-bottom-color: transparent; }
      .list-meta { display: grid; gap: 6px; min-width: 0; }
      .key-actions { justify-content: flex-end; flex-wrap: wrap; }
      .key-meta-line { overflow-wrap: anywhere; word-break: break-word; }
      .user-status-chip { padding: 6px 10px; border-radius: 999px; background: rgba(31, 29, 26, 0.06); color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; }
      .muted-empty { padding: 18px 0; color: var(--muted); }
      .footer-note { color: var(--muted); font-size: 13px; min-height: 20px; }
      .footer-note.good { color: var(--good); }
      .footer-note.bad { color: var(--bad); }
      .footer-note.warn { color: var(--warn); }
      .chart { display: flex; align-items: end; gap: 10px; min-height: 220px; padding-top: 16px; }
      .chart-col { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 8px; }
      .chart-bar { width: 100%; max-width: 60px; min-height: 8px; border-radius: 18px 18px 8px 8px; background: linear-gradient(180deg, #d57b4a 0%, #8d3e21 100%); }
      .chart-label { font-size: 12px; color: var(--muted); }
      .quota { display: grid; gap: 6px; }
      .quota-bar { height: 8px; border-radius: 999px; background: rgba(31, 29, 26, 0.08); overflow: hidden; }
      .quota-bar > span { display: block; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #ef9f6e, #c75c2d); }
      .secret-box { margin-top: 12px; padding: 14px; border-radius: 16px; background: rgba(199, 92, 45, 0.08); border: 1px solid rgba(199, 92, 45, 0.12); word-break: break-all; }
      .wizard-summary { display: grid; gap: 10px; }
      .wizard-summary .status-item .value { font-size: 20px; }
      .helper-copy { color: var(--muted); font-size: 13px; line-height: 1.6; }
      .language-switcher { position: fixed; top: 18px; right: 18px; z-index: 30; }
      .language-switcher button { min-width: 88px; }
      .guide-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .test-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
      .model-catalog-row { align-items: center; }
      .startup-panel-copy { max-width: 64ch; }
      .click-row { width: 100%; justify-content: flex-start; text-align: left; }
      #users-view .panel { min-width: 0; }
      #users-view .view-grid { gap: 16px; }
      #users-view .list-row { min-width: 0; }
      #user-detail, #user-detail .diff-card, #user-detail .field, #user-detail input, #user-detail select { min-width: 0; }
      #user-detail .stack { gap: 14px; }
      #user-detail .panel-header { align-items: flex-start; flex-wrap: wrap; }
      #user-detail .metric-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      #user-detail .metric-card .value { font-size: 22px; }
      #user-detail .actions { justify-content: flex-start; }
      #user-detail .list-row { align-items: center; }
      #user-detail input[type="datetime-local"] { min-width: 0; width: 100%; }
      .users-layout > .panel, .user-key-layout > .diff-card { overflow: hidden; }
      @media (max-width: 1500px) {
        #users-view .span-4, #users-view .span-8 { grid-column: span 12; }
        .users-layout { grid-template-columns: 1fr; }
        .user-key-layout { grid-template-columns: 1fr; }
      }
      @media (max-width: 1360px) {
        .user-key-layout { grid-template-columns: 1fr; }
        #user-detail .metric-grid { grid-template-columns: 1fr; }
      }
      @media (max-width: 1180px) {
        .users-layout { grid-template-columns: 1fr; }
      }
      @media (max-width: 1120px) {
        .auth-grid, .metric-grid, .split, .editor-grid, .history-layout, .users-layout, .form-grid, .user-key-layout, #user-detail .metric-grid, .guide-grid, .test-form-grid, .result-grid { grid-template-columns: 1fr; }
        .span-4, .span-6, .span-8, .span-12 { grid-column: span 12; }
      }
      @media (max-width: 960px) {
        .session-banner { flex-direction: column; }
        .session-summary { grid-template-columns: 1fr; }
      }
    </style>
  </head>
  <body>
    <div class="language-switcher">
      <button class="ghost" id="language-toggle-global" type="button">ZH</button>
    </div>
    <section class="auth-shell hidden" id="login-shell">
      <div class="auth-grid">
        <article class="auth-card">
          <span class="eyebrow">Modelbank Access</span>
          <h1>Sign in to the dashboard.</h1>
          <p>Use a dashboard-enabled account to review usage, manage API keys, test models, and inspect routing decisions.</p>
          <form class="auth-form" id="login-form" method="post" action="/v1/auth/login/form">
            <label class="field"><span>Username</span><input name="username" autocomplete="username" required /></label>
            <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required /></label>
            <button id="login-submit" type="submit">Sign In</button>
          </form>
          <div class="diff-card" style="margin-top: 16px;">
            <div class="panel-header"><div><h2>Change Password</h2><p>Rotate a local dashboard password before signing in.</p></div></div>
            <form class="compact-form" id="login-password-form">
              <label class="field"><span>Username</span><input id="login-password-username" autocomplete="username" /></label>
              <label class="field"><span>Current Password</span><input id="login-password-current" type="password" autocomplete="current-password" /></label>
              <label class="field"><span>New Password</span><input id="login-password-next" type="password" autocomplete="new-password" /></label>
              <label class="field"><span>Confirm New Password</span><input id="login-password-confirm" type="password" autocomplete="new-password" /></label>
              <button class="secondary" id="login-password-submit" type="submit">Update Password</button>
            </form>
            <div class="footer-note" id="login-password-status"></div>
          </div>
          <div class="top-actions" style="margin-top: 14px;"><button class="secondary" id="open-health-from-login" type="button">Open Health JSON</button></div>
          <div class="footer-note" id="login-error"></div>
        </article>
        <aside class="auth-aside">
          <div>
            <span class="eyebrow">First Launch Guide</span>
            <h2 style="margin-top: 14px;">Bring the gateway online in a few steps.</h2>
            <p id="login-health-summary">Checking public gateway status...</p>
          </div>
          <div class="wizard-summary guide-grid">
            <div class="status-item"><div class="subtle">Service</div><div class="value" id="login-service-name">-</div></div>
            <div class="status-item"><div class="subtle">Auth Mode</div><div class="value" id="login-auth-mode">-</div></div>
            <div class="status-item"><div class="subtle">Access URL</div><div class="value" id="login-access-url">-</div></div>
            <div class="status-item"><div class="subtle">Log Store</div><div class="value" id="login-log-store">-</div></div>
          </div>
          <div class="wizard-list" id="login-startup-list"></div>
          <div class="helper-copy">This guide is built from public deployment metadata so you can quickly tell whether the gateway is reachable, whether dashboard users exist, and which parts still need setup.</div>
        </aside>
      </div>
    </section>

    <main class="shell hidden" id="app-shell">
      <section class="panel session-banner">
        <div>
          <span class="eyebrow">Authenticated Session</span>
          <div class="session-summary">
            <div class="status-item"><div class="subtle">Signed In As</div><div class="value" id="current-user">-</div></div>
            <div class="status-item"><div class="subtle">Role</div><div class="value" id="current-role">-</div></div>
            <div class="status-item"><div class="subtle">Tenant</div><div class="value" id="current-tenant">-</div></div>
          </div>
          <div class="footer-note" id="auth-summary">Checking session...</div>
        </div>
        <div class="top-actions">
          <button class="secondary" id="refresh-all-button" type="button">Refresh Data</button>
          <button class="secondary" id="logout-button" type="button">Sign Out</button>
        </div>
      </section>

      <nav class="tabs" id="view-tabs">
        <button class="tab-button" data-view="overview" type="button">Overview</button>
        <button class="tab-button" data-view="keys" type="button">API Keys</button>
        <button class="tab-button" data-view="billing" type="button">Billing</button>
        <button class="tab-button" data-view="files" type="button">Files</button>
        <button class="tab-button" data-view="test" type="button">Model Test</button>
        <button class="tab-button" data-view="routes" type="button">Route Debug</button>
        <button class="tab-button hidden" data-view="operations" type="button">Operations</button>
        <button class="tab-button hidden" data-view="config" type="button">Configuration</button>
        <button class="tab-button hidden" data-view="users" type="button">Users</button>
      </nav>

      <div class="flash hidden" id="app-flash"></div>

      <section class="view" id="overview-view" data-view-panel="overview">
        <div class="view-grid">
          <article class="panel span-12">
            <div class="panel-header">
              <div>
                <span class="eyebrow">Personal Dashboard</span>
                <h2 style="margin-top: 12px;">Your gateway usage at a glance.</h2>
                <p id="overview-window">Current month summary and your active session health.</p>
              </div>
              <div class="subtle" id="overview-last-updated">Waiting for first refresh...</div>
            </div>
            <div class="metric-grid">
              <div class="metric-card"><div class="subtle">Requests</div><div class="value" id="overview-requests">-</div></div>
              <div class="metric-card"><div class="subtle">Success Rate</div><div class="value" id="overview-success">-</div></div>
              <div class="metric-card"><div class="subtle">Tokens</div><div class="value" id="overview-tokens">-</div></div>
              <div class="metric-card"><div class="subtle">Estimated Cost</div><div class="value" id="overview-cost">-</div></div>
            </div>
          </article>

          <article class="panel span-4">
            <div class="panel-header"><div><h2>Request Summary</h2><p>Your own traffic and latency footprint</p></div></div>
            <div class="stack">
              <div class="stack-card"><div class="subtle">Failed Requests</div><div class="value" id="overview-failed">-</div></div>
              <div class="stack-card"><div class="subtle">Streaming Requests</div><div class="value" id="overview-streaming">-</div></div>
              <div class="stack-card"><div class="subtle">Average Latency</div><div class="value" id="overview-latency">-</div></div>
            </div>
          </article>

          <article class="panel span-8">
            <div class="panel-header"><div><h2>Account Security</h2><p>Rotate your dashboard password without leaving the UI</p></div></div>
            <form class="compact-form" id="account-password-form">
              <div class="form-grid">
                <label class="field"><span>Current Password</span><input id="account-password-current" type="password" autocomplete="current-password" /></label>
                <label class="field"><span>New Password</span><input id="account-password-next" type="password" autocomplete="new-password" /></label>
              </div>
              <label class="field"><span>Confirm New Password</span><input id="account-password-confirm" type="password" autocomplete="new-password" /></label>
              <div class="top-actions"><button class="secondary" id="account-password-submit" type="submit">Save New Password</button></div>
            </form>
            <div class="footer-note" id="account-password-status">Use this after your first login to replace the bootstrap password.</div>
          </article>

          <article class="panel span-4"><div class="panel-header"><div><h2>Provider Mix</h2><p>Where your recent traffic has been routed</p></div></div><div class="list" id="my-provider-list"></div></article>
          <article class="panel span-4"><div class="panel-header"><div><h2>Error Categories</h2><p>Useful when troubleshooting retries and limits</p></div></div><div class="list" id="my-error-list"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Current Quotas</h2><p>Quota state is based on your active API keys this billing window</p></div></div><div class="list" id="quota-list"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Provider Health</h2><p>Shared upstream readiness visible to signed-in users</p></div></div><div class="list" id="provider-health-list"></div></article>
          <article class="panel span-12" id="startup-guide-panel"><div class="panel-header"><div><span class="eyebrow">Getting Started</span><h2 style="margin-top: 12px;">Deployment checklist and first-start guidance.</h2><p class="startup-panel-copy" id="startup-guide-summary">This checklist adapts to the current gateway health, auth state, and provider readiness.</p></div><div class="status-pill" id="startup-guide-state">checking</div></div><div class="guide-grid"><div class="status-item"><div class="subtle">Public Access</div><div class="value" id="startup-guide-access">-</div></div><div class="status-item"><div class="subtle">Dashboard Users</div><div class="value" id="startup-guide-auth">-</div></div></div><div class="wizard-list" id="startup-guide-list" style="margin-top: 16px;"></div></article>
        </div>
      </section>

      <section class="view hidden" id="keys-view" data-view-panel="keys">
        <div class="view-grid">
          <article class="panel span-12">
            <div class="panel-header"><div><h2>API Key Management</h2><p>Create, rotate, revoke, and understand quota posture for your personal keys</p></div></div>
            <div class="metric-grid">
              <div class="metric-card"><div class="subtle">Active Keys</div><div class="value" id="my-keys-active">-</div></div>
              <div class="metric-card"><div class="subtle">Revoked</div><div class="value" id="my-keys-revoked">-</div></div>
              <div class="metric-card"><div class="subtle">Expiring Soon</div><div class="value" id="my-keys-expiring">-</div></div>
              <div class="metric-card"><div class="subtle">Quota Scoped</div><div class="value" id="my-keys-limited">-</div></div>
            </div>
          </article>
          <article class="panel span-4">
            <div class="panel-header"><div><h2>Create API Key</h2><p>Keys inherit your role by default and can have their own quotas</p></div></div>
            <form class="compact-form" id="my-key-form">
              <label class="field"><span>Label</span><input id="my-key-label" name="label" placeholder="frontend-dev" /></label>
              <label class="field"><span>Expires At (optional)</span><input id="my-key-expires" name="expiresAt" type="datetime-local" /></label>
              <div class="form-grid">
                <label class="field"><span>Request Limit</span><input id="my-key-request-limit" name="requestLimit" type="number" min="1" placeholder="5000" /></label>
                <label class="field"><span>Token Limit</span><input id="my-key-token-limit" name="tokenLimit" type="number" min="1" placeholder="500000" /></label>
              </div>
              <label class="field"><span>Rate Limit / Minute</span><input id="my-key-rate-limit" name="rateLimitPerMinute" type="number" min="1" placeholder="60" /></label>
              <button id="create-my-key-button" type="submit">Create Key</button>
            </form>
            <div class="footer-note" id="my-key-status">Create a scoped key for your own usage.</div>
            <div class="secret-box hidden" id="my-key-secret-box"><div class="subtle">Copy this secret now. It will not be shown again.</div><div class="name" id="my-key-secret"></div></div>
          </article>
          <article class="panel span-8"><div class="panel-header"><div><h2>My Keys</h2><p>Revoke compromised keys, review limits, and clean up stale credentials</p></div></div><div class="list" id="my-keys-list"></div></article>
        </div>
      </section>
      <section class="view hidden" id="billing-view" data-view-panel="billing">
        <div class="view-grid">
          <article class="panel span-12">
            <div class="panel-header"><div><h2>Personal Billing</h2><p id="billing-window-label">Current month usage by model, key, and provider</p></div></div>
            <div class="metric-grid">
              <div class="metric-card"><div class="subtle">Requests</div><div class="value" id="billing-requests">-</div></div>
              <div class="metric-card"><div class="subtle">Success Rate</div><div class="value" id="billing-success">-</div></div>
              <div class="metric-card"><div class="subtle">Tokens</div><div class="value" id="billing-tokens">-</div></div>
              <div class="metric-card"><div class="subtle">Estimated Cost</div><div class="value" id="billing-cost">-</div></div>
            </div>
          </article>
          <article class="panel span-4"><div class="panel-header"><div><h2>By Model</h2><p>Which models are driving your spend</p></div></div><div class="list" id="billing-models-list"></div></article>
          <article class="panel span-4"><div class="panel-header"><div><h2>By Provider</h2><p>Provider-level cost and request totals</p></div></div><div class="list" id="billing-providers-list"></div></article>
          <article class="panel span-4"><div class="panel-header"><div><h2>By API Key</h2><p>Cost plus quota posture for each key</p></div></div><div class="list" id="billing-api-keys-list"></div></article>
          <article class="panel span-12 hidden" id="admin-billing-section">
            <div class="panel-header"><div><h2>Global Billing</h2><p>Admin-only rollup across tenants and all API keys</p></div></div>
            <div class="metric-grid">
              <div class="metric-card"><div class="subtle">Global Requests</div><div class="value" id="admin-billing-requests">-</div></div>
              <div class="metric-card"><div class="subtle">Global Success Rate</div><div class="value" id="admin-billing-success">-</div></div>
              <div class="metric-card"><div class="subtle">Global Tokens</div><div class="value" id="admin-billing-tokens">-</div></div>
              <div class="metric-card"><div class="subtle">Global Cost</div><div class="value" id="admin-billing-cost">-</div></div>
            </div>
            <div class="split" style="margin-top: 16px;">
              <div class="panel" style="padding: 18px;"><div class="panel-header"><div><h3>Tenants</h3><p>Top tenant spend and quota state</p></div></div><div class="list" id="admin-billing-tenants-list"></div></div>
              <div class="panel" style="padding: 18px;"><div class="panel-header"><div><h3>API Keys</h3><p>Highest cost keys this month</p></div></div><div class="list" id="admin-billing-api-keys-list"></div></div>
            </div>
          </article>
        </div>
      </section>

      <section class="view hidden" id="files-view" data-view-panel="files">
        <div class="view-grid">
          <article class="panel span-4">
            <div class="panel-header"><div><h2>Upload File</h2><p>Store a file for downstream OpenAI-compatible workflows</p></div></div>
            <form class="compact-form" id="file-upload-form">
              <label class="field"><span>Purpose</span><select id="file-purpose"><option value="assistants" selected>assistants</option><option value="batch">batch</option><option value="fine-tune">fine-tune</option><option value="vision">vision</option></select></label>
              <label class="field"><span>Choose File</span><input id="file-upload-input" type="file" required /></label>
              <button id="upload-file-button" type="submit">Upload File</button>
            </form>
            <div class="footer-note" id="file-upload-status">Upload a file to make it available through the files API.</div>
          </article>
          <article class="panel span-8">
            <div class="panel-header"><div><h2>My Files</h2><p>Files visible to your current account and tenant scope</p></div><div class="actions"><label class="field" style="min-width: 180px;"><span>Purpose Filter</span><select id="files-purpose-filter"><option value="">All purposes</option><option value="assistants">assistants</option><option value="batch">batch</option><option value="fine-tune">fine-tune</option><option value="vision">vision</option></select></label><button class="secondary" id="reload-files-button" type="button">Reload Files</button></div></div>
            <div class="list" id="files-list"></div>
          </article>
          <article class="panel span-12">
            <div class="panel-header"><div><h2>Audio Transcription</h2><p>Send audio through the OpenAI-compatible transcription route and inspect the response</p></div></div>
            <form class="compact-form" id="audio-transcription-form">
              <div class="form-grid"><label class="field"><span>Model</span><input id="audio-model" value="whisper-1" /></label><label class="field"><span>Language (optional)</span><input id="audio-language" placeholder="zh" /></label></div>
              <div class="form-grid"><label class="field"><span>Prompt (optional)</span><input id="audio-prompt" placeholder="Add punctuation and speaker labels if possible" /></label><label class="field"><span>Response Format</span><select id="audio-response-format"><option value="json" selected>json</option><option value="verbose_json">verbose_json</option><option value="text">text</option></select></label></div>
              <label class="field"><span>Audio File</span><input id="audio-file-input" type="file" accept="audio/*" required /></label>
              <button id="transcribe-audio-button" type="submit">Transcribe Audio</button>
            </form>
            <div class="footer-note" id="audio-transcription-status">Choose an audio clip to create a transcription.</div>
            <pre id="audio-transcription-result">No transcription yet.</pre>
          </article>
        </div>
      </section>

      <section class="view hidden" id="test-view" data-view-panel="test">
        <div class="view-grid">
          <article class="panel span-4">
            <div class="panel-header"><div><h2>Model Test</h2><p>Run a lightweight request through the gateway and inspect both output and routing headers</p></div></div>
            <form class="compact-form" id="model-test-form">
              <div class="test-form-grid">
                <label class="field"><span>Endpoint</span><select id="test-endpoint"><option value="chat" selected>Chat Completions</option><option value="responses">Responses</option><option value="embeddings">Embeddings</option></select></label>
                <label class="field"><span>Model</span><select id="test-model"></select></label>
              </div>
              <div class="test-form-grid">
                <label class="field"><span>Temperature</span><input id="test-temperature" type="number" min="0" max="2" step="0.1" value="0.2" /></label>
                <label class="field"><span>Max Tokens</span><input id="test-max-tokens" type="number" min="1" step="1" value="256" /></label>
              </div>
              <label class="field"><span>System Instructions (optional)</span><textarea id="test-system" style="min-height: 120px;">You are a concise assistant helping validate gateway behavior.</textarea></label>
              <label class="field"><span>Prompt / Input</span><textarea id="test-input" style="min-height: 180px;">Say hello and summarize which gateway you are running behind.</textarea></label>
              <div class="actions"><button id="run-model-test-button" type="submit">Run Test</button><button class="secondary" id="open-route-debug-from-test" type="button">Send To Route Debug</button></div>
            </form>
            <div class="footer-note" id="model-test-status">Choose a model and run a quick gateway validation.</div>
          </article>
          <article class="panel span-8">
            <div class="panel-header"><div><h2>Test Result</h2><p>Output body plus the gateway route headers for this request</p></div></div>
            <div class="result-grid">
              <div class="metric-card"><div class="subtle">Resolved Model</div><div class="value" id="test-route-model">-</div></div>
              <div class="metric-card"><div class="subtle">Provider</div><div class="value" id="test-route-provider">-</div></div>
              <div class="metric-card"><div class="subtle">Selection Mode</div><div class="value" id="test-selection-mode">-</div></div>
            </div>
            <div class="code-meta" style="margin-top: 16px;"><div class="subtle" id="model-test-meta">No test run yet.</div><div class="badge-row" id="model-test-badges"></div></div>
            <pre class="test-output" id="model-test-output">No test run yet.</pre>
          </article>
          <article class="panel span-12"><div class="panel-header"><div><h2>Available Models</h2><p>Models visible to the current account, including current availability state</p></div></div><div class="list" id="model-test-catalog"></div></article>
        </div>
      </section>

      <section class="view hidden" id="routes-view" data-view-panel="routes">
        <div class="view-grid">
          <article class="panel span-4">
            <div class="panel-header"><div><h2>Route Debug</h2><p>Preview routing decisions before sending a real request</p></div></div>
            <form class="compact-form" id="route-debug-form">
              <label class="field"><span>Model</span><select id="route-model"></select></label>
              <label class="field"><span>System Instructions (optional)</span><textarea id="route-system" style="min-height: 120px;">You are validating route selection and fallback behavior.</textarea></label>
              <label class="field"><span>User Prompt</span><textarea id="route-prompt" style="min-height: 150px;">Explain which upstream provider would be selected for this model.</textarea></label>
              <div class="test-form-grid">
                <label class="field"><span>Cost Preference</span><select id="route-cost-preference"><option value="">Default</option><option value="speed">Speed</option><option value="cost">Cost</option><option value="balanced">Balanced</option></select></label>
                <label class="field"><span>Stream Intent</span><select id="route-stream"><option value="false" selected>Non-stream</option><option value="true">Streaming</option></select></label>
              </div>
              <div class="test-form-grid">
                <label class="field"><span>Estimated Input Tokens</span><input id="route-estimated-input" type="number" min="1" step="1" placeholder="800" /></label>
                <label class="field"><span>Estimated Total Tokens</span><input id="route-estimated-total" type="number" min="1" step="1" placeholder="1600" /></label>
              </div>
              <div class="field"><span>Required Capabilities</span><div class="capability-pills" id="route-capabilities"><label><input data-route-capability type="checkbox" value="chat" checked />chat</label><label><input data-route-capability type="checkbox" value="streaming" />streaming</label><label><input data-route-capability type="checkbox" value="tools" />tools</label><label><input data-route-capability type="checkbox" value="structured-output" />structured-output</label><label><input data-route-capability type="checkbox" value="vision" />vision</label><label><input data-route-capability type="checkbox" value="reasoning" />reasoning</label><label><input data-route-capability type="checkbox" value="embeddings" />embeddings</label></div></div>
              <div class="actions"><button id="run-route-debug-button" type="submit">Preview Route</button><button class="secondary" id="copy-route-into-test-button" type="button">Use In Model Test</button></div>
            </form>
            <div class="footer-note" id="route-debug-status">Preview how the router will pick a provider before you send real traffic.</div>
          </article>
          <article class="panel span-8">
            <div class="panel-header"><div><h2>Route Preview Result</h2><p>Selected route, fallback chain, and the router explanation payload</p></div></div>
            <div class="result-grid">
              <div class="metric-card"><div class="subtle">Selected Model</div><div class="value" id="route-selected-model">-</div></div>
              <div class="metric-card"><div class="subtle">Provider</div><div class="value" id="route-selected-provider">-</div></div>
              <div class="metric-card"><div class="subtle">Selection Mode</div><div class="value" id="route-selection-mode">-</div></div>
            </div>
            <div class="split" style="margin-top: 16px;"><div class="diff-card"><div class="name">Fallback Chain</div><div class="list" id="route-fallback-list"></div></div><div class="diff-card"><div class="name">Selection Reasons</div><div class="list" id="route-reasons-list"></div></div></div>
            <div class="diff-card" style="margin-top: 16px;"><div class="name">Explanation JSON</div><pre class="test-output" id="route-explanation-output">No route preview yet.</pre></div>
          </article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Visible Models</h2><p>Models and availability from the route preview context</p></div></div><div class="list" id="route-visible-models-list"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Visible Providers</h2><p>Provider availability and health used to make the decision</p></div></div><div class="list" id="route-visible-providers-list"></div></article>
        </div>
      </section>

      <section class="view hidden" id="operations-view" data-view-panel="operations">
        <div class="view-grid">
          <article class="panel span-12">
            <div class="panel-header">
              <div>
                <span class="eyebrow">Operator View</span>
                <h2 style="margin-top: 12px;">Global traffic and routing posture.</h2>
                <p>Only operator and admin accounts can see multi-tenant traffic and endpoint-level statistics.</p>
              </div>
              <div class="actions">
                <label class="field" style="min-width: 150px;"><span>Time Range</span><select id="operations-range-select"><option value="1">Last 24h</option><option value="7" selected>Last 7d</option><option value="30">Last 30d</option></select></label>
                <button class="secondary" id="open-health-button" type="button">Open Health JSON</button>
              </div>
            </div>
            <div class="metric-grid">
              <div class="metric-card"><div class="subtle">Requests</div><div class="value" id="operations-requests">-</div></div>
              <div class="metric-card"><div class="subtle">Success Rate</div><div class="value" id="operations-success">-</div></div>
              <div class="metric-card"><div class="subtle">Average Latency</div><div class="value" id="operations-latency">-</div></div>
              <div class="metric-card"><div class="subtle">Healthy Providers</div><div class="value" id="operations-providers">-</div></div>
            </div>
            <div class="footer-note" id="operations-status">Waiting for operator data...</div>
          </article>
          <article class="panel span-4"><div class="panel-header"><div><h2>Gateway Status</h2><p>Shared deployment and config metadata</p></div></div><div class="stack"><div class="status-item"><div class="subtle">Service</div><div class="value" id="service-name">-</div></div><div class="status-item"><div class="subtle">Models Config</div><div class="value" id="models-path">-</div></div><div class="status-item"><div class="subtle">Providers Config</div><div class="value" id="providers-path">-</div></div><div class="status-item"><div class="subtle">Log Store</div><div class="value" id="log-store-kind">-</div></div><div class="status-item"><div class="subtle">Remote Access</div><div class="value" id="access-url">-</div></div></div></article>
          <article class="panel span-8"><div class="panel-header"><div><h2>Daily Traffic</h2><p>Requests per day across the selected time window</p></div></div><div class="chart" id="daily-chart"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Models</h2><p>Top models by volume and success</p></div></div><div class="list" id="models-list"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Tenants</h2><p>Top tenant traffic over the selected window</p></div></div><div class="list" id="tenants-list"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Endpoints</h2><p>Traffic split by API surface</p></div></div><div class="list" id="endpoints-list"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Global Providers</h2><p>Provider request totals for the same window</p></div></div><div class="list" id="provider-usage-list"></div></article>
          <article class="panel span-12"><div class="panel-header"><div><h2>Active Alerts</h2><p>Threshold-based warnings derived from recent gateway traffic</p></div></div><div class="list" id="operations-alerts-list"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Error Tracking</h2><p>Top recurring failures by endpoint, model, and provider</p></div></div><div class="list" id="operations-errors-list"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Slow Requests</h2><p>Highest latency requests in the selected time window</p></div></div><div class="list" id="operations-slow-list"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Provider SLA</h2><p>Success rate, p95 latency, and slow-request counts per provider</p></div></div><div class="list" id="operations-sla-list"></div></article>
          <article class="panel span-6"><div class="panel-header"><div><h2>Route Audit</h2><p>Selection mode, failover attempts, and routing reasons</p></div></div><div class="list" id="operations-routes-list"></div></article>
        </div>
      </section>

      <section class="view hidden" id="config-view" data-view-panel="config">
        <div class="view-grid">
          <article class="panel span-12">
            <div class="panel-header"><div><h2>Configuration Workspace</h2><p>Admin-only editing, preview, save, and rollback for env, models, and providers</p></div><div class="actions"><button class="secondary" id="load-config-button" type="button">Reload Config</button><button class="secondary" id="preview-config-button" type="button">Preview Changes</button></div></div>
            <div class="editor-grid">
              <section class="diff-card"><div><div class="name">Environment</div><div class="subtle" id="env-config-path">-</div></div><textarea id="env-editor" spellcheck="false" placeholder="# OPENAI_API_KEY=..."></textarea><button class="secondary" id="save-env-button" type="button">Save Env</button></section>
              <section class="diff-card"><div><div class="name">Models</div><div class="subtle" id="models-config-path-editor">-</div></div><textarea id="models-editor" spellcheck="false" placeholder="{&#10;  &quot;models&quot;: []&#10;}"></textarea><button class="secondary" id="save-models-button" type="button">Save Models</button></section>
              <section class="diff-card"><div><div class="name">Providers</div><div class="subtle" id="providers-config-path-editor">-</div></div><textarea id="providers-editor" spellcheck="false" placeholder="{&#10;  &quot;providers&quot;: []&#10;}"></textarea><button class="secondary" id="save-providers-button" type="button">Save Providers</button></section>
            </div>
            <div class="footer-note" id="config-status">Config editor is ready.</div>
          </article>
          <article class="panel span-12">
            <div class="panel-header"><div><h2>Preview Diff</h2><p>Compare editor contents with the live config before saving</p></div></div>
            <div class="split"><div class="diff-card" id="env-preview"></div><div class="diff-card" id="models-preview"></div></div>
            <div class="split" style="margin-top: 16px;"><div class="diff-card" id="providers-preview"></div><div class="diff-card"><div class="name">Preview Status</div><div class="footer-note" id="config-preview-status">No preview generated yet.</div></div></div>
          </article>
          <article class="panel span-12"><div class="panel-header"><div><h2>Admin Tools</h2><p>Run migrations and cleanup from the dashboard</p></div></div><div class="actions"><button class="secondary" id="migrate-sqlite-button" type="button">Migrate JSONL to SQLite</button><button class="secondary" id="export-mysql-button" type="button">Export SQLite to MySQL SQL</button><button class="secondary" id="import-mysql-button" type="button">Import MySQL SQL to SQLite</button><button class="secondary" id="prune-logs-button" type="button">Run Retention Cleanup</button></div><div class="footer-note" id="admin-tools-status">Admin tools are ready.</div></article><article class="panel span-12">
            <div class="panel-header"><div><h2>Version History</h2><p>Inspect a saved version and roll back if needed</p></div></div>
            <div class="history-layout"><div class="panel" style="padding: 18px;"><div class="list" id="config-history-list"></div></div><div class="panel" style="padding: 18px;"><div id="config-history-detail"></div></div></div>
          </article>
        </div>
      </section>

      <section class="view hidden" id="users-view" data-view-panel="users">
        <div class="view-grid">
          <article class="panel span-4">
            <div class="panel-header"><div><h2>Create User</h2><p>Provision a dashboard account and initial role</p></div></div>
            <form class="compact-form" id="create-user-form">
              <div class="form-grid"><label class="field"><span>Username</span><input id="create-user-username" name="username" required /></label><label class="field"><span>Display Name</span><input id="create-user-display-name" name="displayName" /></label></div>
              <div class="form-grid"><label class="field"><span>Password</span><input id="create-user-password" name="password" type="password" required /></label><label class="field"><span>Role</span><select id="create-user-role" name="role"><option value="user" selected>User</option><option value="operator">Operator</option><option value="admin">Admin</option></select></label></div>
              <label class="field"><span>Tenant</span><input id="create-user-tenant" name="tenantId" placeholder="team-alpha" /></label>
              <button id="create-user-button" type="submit">Create User</button>
            </form>
            <div class="footer-note" id="create-user-status">Create a user before issuing managed keys.</div>
          </article>
          <article class="panel span-12"><div class="panel-header"><div><h2>User Management</h2><p>Directory on the left, selected user detail and keys on the right</p></div></div><div class="users-layout"><div class="panel" style="padding: 18px;"><div class="list" id="users-list"></div></div><div class="panel" style="padding: 18px;"><div id="user-detail"></div></div></div></article>
        </div>
      </section>
    </main>

    <script type="application/json" id="dashboard-initial-principal">${initialPrincipalJson}</script>
    <script type="application/json" id="dashboard-initial-login-error">${initialLoginErrorJson}</script>
    <script>
      const initialPrincipal = JSON.parse(document.getElementById('dashboard-initial-principal')?.textContent ?? 'null')
      const initialLoginError = JSON.parse(document.getElementById('dashboard-initial-login-error')?.textContent ?? '""')
      const VIEW_REQUIREMENTS = { overview: 'user', keys: 'user', billing: 'user', files: 'user', test: 'user', routes: 'user', operations: 'operator', config: 'admin', users: 'admin' }
      const LANGUAGE_STORAGE_KEY = 'modelbank-dashboard-language'
      const ZH_TRANSLATIONS = {
        'modelbank dashboard': 'modelbank 控制台',
        'Modelbank Access': 'Modelbank 访问',
        'Sign in to the dashboard.': '登录控制台。',
        'Use a dashboard-enabled account to review usage, manage API keys, test models, and inspect routing decisions.': '使用已启用 dashboard 的账户查看用量、管理 API key、测试模型并检查路由决策。',
        'Username': '用户名',
        'Password': '密码',
        'Sign In': '登录',
        'Change Password': '修改密码',
        'Rotate a local dashboard password before signing in.': '在登录前轮换本地 dashboard 密码。',
        'Current Password': '当前密码',
        'New Password': '新密码',
        'Confirm New Password': '确认新密码',
        'Update Password': '更新密码',
        'Open Health JSON': '打开 Health JSON',
        'First Launch Guide': '首次启动向导',
        'Bring the gateway online in a few steps.': '通过几个步骤让网关上线。',
        'Checking public gateway status...': '正在检查公开网关状态...',
        'Service': '服务',
        'Auth Mode': '认证模式',
        'Access URL': '访问地址',
        'Log Store': '日志存储',
        'This guide is built from public deployment metadata so you can quickly tell whether the gateway is reachable, whether dashboard users exist, and which parts still need setup.': '这个向导基于公开部署元数据生成，便于你快速确认网关是否可达、dashboard 用户是否存在，以及哪些部分还需要配置。',
        'Authenticated Session': '当前会话',
        'Signed In As': '当前用户',
        'Role': '角色',
        'Tenant': '租户',
        'Checking session...': '正在检查会话...',
        'Refresh Data': '刷新数据',
        'Sign Out': '退出登录',
        'Overview': '概览',
        'Billing': '计费',
        'Files': '文件',
        'Model Test': '模型测试',
        'Route Debug': '路由调试',
        'Operations': '运维观测',
        'Configuration': '配置管理',
        'Users': '用户管理',
        'Personal Dashboard': '个人控制台',
        'Your gateway usage at a glance.': '快速查看你的网关使用情况。',
        'Current month summary and your active session health.': '当前月份汇总与当前会话状态。',
        'Waiting for first refresh...': '等待首次刷新...',
        'Requests': '请求数',
        'Success Rate': '成功率',
        'Estimated Cost': '预估成本',
        'Request Summary': '请求摘要',
        'Your own traffic and latency footprint': '你的请求流量与延迟概况',
        'Failed Requests': '失败请求',
        'Streaming Requests': '流式请求',
        'Average Latency': '平均延迟',
        'Account Security': '账户安全',
        'Rotate your dashboard password without leaving the UI': '无需离开 UI 即可轮换 dashboard 密码',
        'Save New Password': '保存新密码',
        'Use this after your first login to replace the bootstrap password.': '首次登录后建议用这里替换 bootstrap 初始密码。',
        'Provider Mix': 'Provider 分布',
        'Where your recent traffic has been routed': '近期流量被路由到哪里',
        'Error Categories': '错误分类',
        'Useful when troubleshooting retries and limits': '适合排查重试与限额问题',
        'Current Quotas': '当前配额',
        'Quota state is based on your active API keys this billing window': '配额状态基于当前计费窗口内处于启用状态的 API key',
        'Provider Health': 'Provider 健康状态',
        'Shared upstream readiness visible to signed-in users': '已登录用户可见的共享上游健康状态',
        'Getting Started': '开始使用',
        'Deployment checklist and first-start guidance.': '部署检查清单与首次启动指引。',
        'This checklist adapts to the current gateway health, auth state, and provider readiness.': '这个清单会根据当前网关健康状态、认证状态和 provider 就绪情况动态调整。',
        'checking': '检查中',
        'Public Access': '公开访问',
        'Dashboard Users': 'Dashboard 用户',
        'API Key Management': 'API Key 管理',
        'Create, rotate, revoke, and understand quota posture for your personal keys': '创建、轮换、撤销个人 API key，并查看配额状态',
        'Active Keys': '启用中的 Keys',
        'Revoked': '已撤销',
        'Expiring Soon': '即将过期',
        'Quota Scoped': '带配额限制',
        'Create API Key': '创建 API Key',
        'Label': '标签',
        'Expires At (optional)': '过期时间（可选）',
        'Request Limit': '请求上限',
        'Token Limit': 'Token 上限',
        'Rate Limit / Minute': '每分钟速率限制',
        'Create Key': '创建 Key',
        'My Keys': '我的 Keys',
        'Personal Billing': '个人计费',
        'By Model': '按模型',
        'By Provider': '按 Provider',
        'By API Key': '按 API Key',
        'Global Billing': '全局计费',
        'Create User': '创建用户',
        'Display Name': '显示名称',
        'User': '普通用户',
        'Operator': '运维',
        'Admin': '管理员',
        'User Management': '用户管理',
        'History Detail': '历史详情',
        'Models': '模型',
        'Latency': '延迟',
        'Create Managed Key': '创建托管 Key',
        'Tenant Override': '租户覆盖',
        'User Keys': '用户 Keys',
        'Delete': '删除',
        'Revoke': '撤销',
        'Download': '下载',
        'Password updated. Sign in with the new password.': '密码已更新，请使用新密码登录。',
        'Password updated for the current session user.': '当前登录用户的密码已更新。',
        'Session expired. Please sign in again.': '会话已过期，请重新登录。',
        'Model test completed successfully.': '模型测试已成功完成。',
        'Route preview generated.': '已生成路由预览。',
        'User created successfully.': '用户创建成功。',
        'Managed key created successfully.': '托管 Key 创建成功。',
        'User updated successfully.': '用户更新成功。',
        'Managed key revoked.': '托管 Key 已撤销。',
        'Managed key deleted.': '托管 Key 已删除。',
        'Files reloaded.': '文件已重新加载。',
        'ready': '就绪',
        'check': '检查',
        'attention': '注意',
        'deployment ready': '部署就绪',
        'setup recommended': '建议继续配置',
        'active': '启用',
        'disabled': '禁用'
      }
      const EN_TRANSLATIONS = Object.fromEntries(Object.entries(ZH_TRANSLATIONS).map(([english, chinese]) => [chinese, english]))

      const state = {
        principal: initialPrincipal,
        language: (() => { try { return window.localStorage.getItem(LANGUAGE_STORAGE_KEY) === 'zh' ? 'zh' : 'en' } catch { return 'en' } })(),
        currentView: 'overview',
        health: null,
        providerHealth: [],
        catalog: { models: [], providers: [] },
        publicStartup: { loaded: false, healthError: '' },
        meStats: null,
        myKeys: [],
        myBilling: null,
        modelTest: null,
        routeDebug: null,
        files: [],
        operations: { models: [], daily: [], tenants: [], endpoints: [], providers: [], alerts: [], errors: [], slowRequests: [], providerSla: [], routes: [] },
        config: null,
        configHistory: [],
        selectedHistoryId: null,
        configHistoryDetail: null,
        users: [],
        selectedUserId: null,
        selectedUserDetail: null,
        selectedUserUsage: null,
        adminBilling: null,
      }

      const elements = {
        loginShell: document.getElementById('login-shell'),
        appShell: document.getElementById('app-shell'),
        loginForm: document.getElementById('login-form'),
        loginSubmit: document.getElementById('login-submit'),
        loginPasswordForm: document.getElementById('login-password-form'),
        loginPasswordSubmit: document.getElementById('login-password-submit'),
        loginPasswordStatus: document.getElementById('login-password-status'),
        languageToggleGlobal: document.getElementById('language-toggle-global'),
        loginError: document.getElementById('login-error'),
        openHealthFromLogin: document.getElementById('open-health-from-login'),
        loginHealthSummary: document.getElementById('login-health-summary'),
        loginServiceName: document.getElementById('login-service-name'),
        loginAuthMode: document.getElementById('login-auth-mode'),
        loginAccessUrl: document.getElementById('login-access-url'),
        loginLogStore: document.getElementById('login-log-store'),
        loginStartupList: document.getElementById('login-startup-list'),
        currentUser: document.getElementById('current-user'),
        currentRole: document.getElementById('current-role'),
        currentTenant: document.getElementById('current-tenant'),
        authSummary: document.getElementById('auth-summary'),
        refreshAllButton: document.getElementById('refresh-all-button'),
        logoutButton: document.getElementById('logout-button'),
        appFlash: document.getElementById('app-flash'),
        tabs: Array.from(document.querySelectorAll('[data-view]')),
        viewPanels: Array.from(document.querySelectorAll('[data-view-panel]')),
        overviewWindow: document.getElementById('overview-window'),
        overviewLastUpdated: document.getElementById('overview-last-updated'),
        overviewRequests: document.getElementById('overview-requests'),
        overviewSuccess: document.getElementById('overview-success'),
        overviewTokens: document.getElementById('overview-tokens'),
        overviewCost: document.getElementById('overview-cost'),
        overviewFailed: document.getElementById('overview-failed'),
        overviewStreaming: document.getElementById('overview-streaming'),
        overviewLatency: document.getElementById('overview-latency'),
        myProviderList: document.getElementById('my-provider-list'),
        myErrorList: document.getElementById('my-error-list'),
        quotaList: document.getElementById('quota-list'),
        providerHealthList: document.getElementById('provider-health-list'),
        startupGuidePanel: document.getElementById('startup-guide-panel'),
        startupGuideSummary: document.getElementById('startup-guide-summary'),
        startupGuideState: document.getElementById('startup-guide-state'),
        startupGuideAccess: document.getElementById('startup-guide-access'),
        startupGuideAuth: document.getElementById('startup-guide-auth'),
        startupGuideList: document.getElementById('startup-guide-list'),
        accountPasswordForm: document.getElementById('account-password-form'),
        accountPasswordSubmit: document.getElementById('account-password-submit'),
        accountPasswordStatus: document.getElementById('account-password-status'),
        myKeyForm: document.getElementById('my-key-form'),
        createMyKeyButton: document.getElementById('create-my-key-button'),
        myKeyStatus: document.getElementById('my-key-status'),
        myKeySecretBox: document.getElementById('my-key-secret-box'),
        myKeySecret: document.getElementById('my-key-secret'),
        myKeysList: document.getElementById('my-keys-list'),
        myKeysActive: document.getElementById('my-keys-active'),
        myKeysRevoked: document.getElementById('my-keys-revoked'),
        myKeysExpiring: document.getElementById('my-keys-expiring'),
        myKeysLimited: document.getElementById('my-keys-limited'),
        billingWindowLabel: document.getElementById('billing-window-label'),
        billingRequests: document.getElementById('billing-requests'),
        billingSuccess: document.getElementById('billing-success'),
        billingTokens: document.getElementById('billing-tokens'),
        billingCost: document.getElementById('billing-cost'),
        billingModelsList: document.getElementById('billing-models-list'),
        billingProvidersList: document.getElementById('billing-providers-list'),
        billingApiKeysList: document.getElementById('billing-api-keys-list'),
        adminBillingSection: document.getElementById('admin-billing-section'),
        adminBillingRequests: document.getElementById('admin-billing-requests'),
        adminBillingSuccess: document.getElementById('admin-billing-success'),
        adminBillingTokens: document.getElementById('admin-billing-tokens'),
        adminBillingCost: document.getElementById('admin-billing-cost'),
        adminBillingTenantsList: document.getElementById('admin-billing-tenants-list'),
        adminBillingApiKeysList: document.getElementById('admin-billing-api-keys-list'),
        fileUploadForm: document.getElementById('file-upload-form'),
        uploadFileButton: document.getElementById('upload-file-button'),
        fileUploadStatus: document.getElementById('file-upload-status'),
        fileUploadInput: document.getElementById('file-upload-input'),
        filePurpose: document.getElementById('file-purpose'),
        filesPurposeFilter: document.getElementById('files-purpose-filter'),
        reloadFilesButton: document.getElementById('reload-files-button'),
        filesList: document.getElementById('files-list'),
        audioTranscriptionForm: document.getElementById('audio-transcription-form'),
        transcribeAudioButton: document.getElementById('transcribe-audio-button'),
        audioModel: document.getElementById('audio-model'),
        audioLanguage: document.getElementById('audio-language'),
        audioPrompt: document.getElementById('audio-prompt'),
        audioResponseFormat: document.getElementById('audio-response-format'),
        audioFileInput: document.getElementById('audio-file-input'),
        audioTranscriptionStatus: document.getElementById('audio-transcription-status'),
        audioTranscriptionResult: document.getElementById('audio-transcription-result'),
        modelTestForm: document.getElementById('model-test-form'),
        testEndpoint: document.getElementById('test-endpoint'),
        testModel: document.getElementById('test-model'),
        testTemperature: document.getElementById('test-temperature'),
        testMaxTokens: document.getElementById('test-max-tokens'),
        testSystem: document.getElementById('test-system'),
        testInput: document.getElementById('test-input'),
        runModelTestButton: document.getElementById('run-model-test-button'),
        openRouteDebugFromTest: document.getElementById('open-route-debug-from-test'),
        modelTestStatus: document.getElementById('model-test-status'),
        modelTestOutput: document.getElementById('model-test-output'),
        modelTestMeta: document.getElementById('model-test-meta'),
        modelTestBadges: document.getElementById('model-test-badges'),
        testRouteModel: document.getElementById('test-route-model'),
        testRouteProvider: document.getElementById('test-route-provider'),
        testSelectionMode: document.getElementById('test-selection-mode'),
        modelTestCatalog: document.getElementById('model-test-catalog'),
        routeDebugForm: document.getElementById('route-debug-form'),
        routeModel: document.getElementById('route-model'),
        routeSystem: document.getElementById('route-system'),
        routePrompt: document.getElementById('route-prompt'),
        routeCostPreference: document.getElementById('route-cost-preference'),
        routeStream: document.getElementById('route-stream'),
        routeEstimatedInput: document.getElementById('route-estimated-input'),
        routeEstimatedTotal: document.getElementById('route-estimated-total'),
        runRouteDebugButton: document.getElementById('run-route-debug-button'),
        copyRouteIntoTestButton: document.getElementById('copy-route-into-test-button'),
        routeDebugStatus: document.getElementById('route-debug-status'),
        routeSelectedModel: document.getElementById('route-selected-model'),
        routeSelectedProvider: document.getElementById('route-selected-provider'),
        routeSelectionMode: document.getElementById('route-selection-mode'),
        routeFallbackList: document.getElementById('route-fallback-list'),
        routeReasonsList: document.getElementById('route-reasons-list'),
        routeExplanationOutput: document.getElementById('route-explanation-output'),
        routeVisibleModelsList: document.getElementById('route-visible-models-list'),
        routeVisibleProvidersList: document.getElementById('route-visible-providers-list'),
        operationsRangeSelect: document.getElementById('operations-range-select'),
        openHealthButton: document.getElementById('open-health-button'),
        operationsRequests: document.getElementById('operations-requests'),
        operationsSuccess: document.getElementById('operations-success'),
        operationsLatency: document.getElementById('operations-latency'),
        operationsProviders: document.getElementById('operations-providers'),
        operationsStatus: document.getElementById('operations-status'),
        serviceName: document.getElementById('service-name'),
        modelsPath: document.getElementById('models-path'),
        providersPath: document.getElementById('providers-path'),
        logStoreKind: document.getElementById('log-store-kind'),
        dailyChart: document.getElementById('daily-chart'),
        modelsList: document.getElementById('models-list'),
        tenantsList: document.getElementById('tenants-list'),
        endpointsList: document.getElementById('endpoints-list'),
        providerUsageList: document.getElementById('provider-usage-list'),
        operationsAlertsList: document.getElementById('operations-alerts-list'),
        operationsErrorsList: document.getElementById('operations-errors-list'),
        operationsSlowList: document.getElementById('operations-slow-list'),
        operationsSlaList: document.getElementById('operations-sla-list'),
        operationsRoutesList: document.getElementById('operations-routes-list'),
        accessUrl: document.getElementById('access-url'),
        loadConfigButton: document.getElementById('load-config-button'),
        previewConfigButton: document.getElementById('preview-config-button'),
        saveEnvButton: document.getElementById('save-env-button'),
        saveModelsButton: document.getElementById('save-models-button'),
        saveProvidersButton: document.getElementById('save-providers-button'),
        envConfigPath: document.getElementById('env-config-path'),
        modelsConfigPathEditor: document.getElementById('models-config-path-editor'),
        providersConfigPathEditor: document.getElementById('providers-config-path-editor'),
        envEditor: document.getElementById('env-editor'),
        modelsEditor: document.getElementById('models-editor'),
        providersEditor: document.getElementById('providers-editor'),
        configStatus: document.getElementById('config-status'),
        envPreview: document.getElementById('env-preview'),
        modelsPreview: document.getElementById('models-preview'),
        providersPreview: document.getElementById('providers-preview'),
        configPreviewStatus: document.getElementById('config-preview-status'),
        configHistoryList: document.getElementById('config-history-list'),
        configHistoryDetail: document.getElementById('config-history-detail'),
        migrateSqliteButton: document.getElementById('migrate-sqlite-button'),
        exportMysqlButton: document.getElementById('export-mysql-button'),
        importMysqlButton: document.getElementById('import-mysql-button'),
        pruneLogsButton: document.getElementById('prune-logs-button'),
        adminToolsStatus: document.getElementById('admin-tools-status'),
        createUserForm: document.getElementById('create-user-form'),
        createUserButton: document.getElementById('create-user-button'),
        createUserStatus: document.getElementById('create-user-status'),
        usersList: document.getElementById('users-list'),
        userDetail: document.getElementById('user-detail'),
      }
      let isApplyingTranslations = false
      let translationObserver

      function translateExactText(textValue) {
        const dictionary = state.language === 'zh' ? ZH_TRANSLATIONS : EN_TRANSLATIONS
        const raw = String(textValue ?? '')
        const trimmed = raw.trim()
        if (!trimmed) return raw
        const translated = dictionary[trimmed]
        if (!translated) return raw
        return raw.replace(trimmed, translated)
      }

      function applyTranslationsToDom(root) {
        const targetRoot = root || document.body
        if (!targetRoot) return
        const toggleLabel = state.language === 'zh' ? 'EN' : 'ZH'
        document.documentElement.lang = state.language === 'zh' ? 'zh-CN' : 'en'
        document.title = state.language === 'zh' ? 'modelbank 控制台' : 'modelbank dashboard'
        if (elements.languageToggleGlobal) elements.languageToggleGlobal.textContent = toggleLabel
        isApplyingTranslations = true
        try {
          const walker = document.createTreeWalker(targetRoot, NodeFilter.SHOW_TEXT)
          const nodes = []
          let currentNode = walker.nextNode()
          while (currentNode) {
            const parentTag = currentNode.parentElement?.tagName
            if (parentTag !== 'SCRIPT' && parentTag !== 'STYLE' && parentTag !== 'PRE' && parentTag !== 'TEXTAREA') {
              nodes.push(currentNode)
            }
            currentNode = walker.nextNode()
          }
          for (const node of nodes) {
            const nextValue = translateExactText(node.textContent)
            if (nextValue !== node.textContent) node.textContent = nextValue
          }
          const placeholders = targetRoot.querySelectorAll ? targetRoot.querySelectorAll('[placeholder]') : []
          for (const node of placeholders) {
            const placeholder = node.getAttribute('placeholder')
            const nextPlaceholder = translateExactText(placeholder)
            if (nextPlaceholder !== placeholder) node.setAttribute('placeholder', nextPlaceholder)
          }
        } finally {
          isApplyingTranslations = false
        }
      }

      function persistLanguage() {
        try {
          window.localStorage.setItem(LANGUAGE_STORAGE_KEY, state.language)
        } catch {}
      }

      function setLanguage(language) {
        state.language = language === 'zh' ? 'zh' : 'en'
        persistLanguage()
        applyTranslationsToDom(document.body)
      }

      function toggleLanguage() {
        setLanguage(state.language === 'zh' ? 'en' : 'zh')
      }

      function ensureTranslationObserver() {
        if (translationObserver || !document.body) return
        translationObserver = new MutationObserver(() => {
          if (isApplyingTranslations) return
          if (state.language === 'zh') {
            applyTranslationsToDom(document.body)
          }
        })
        translationObserver.observe(document.body, { childList: true, subtree: true, characterData: true })
      }

      function roleRank(role) {
        if (role === 'admin') return 3
        if (role === 'operator') return 2
        return 1
      }

      function canAccess(role, minimumRole) {
        return roleRank(role) >= roleRank(minimumRole)
      }

      function describePrincipal(principal) {
        return principal?.displayName || principal?.username || principal?.label || 'Unknown user'
      }

      function escapeHtml(value) {
        return String(value ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;')
      }

      function formatNumber(value) {
        const numberValue = Number(value ?? 0)
        return Number.isFinite(numberValue) ? numberValue.toLocaleString() : '-'
      }

      function formatPercent(value) {
        const numberValue = Number(value ?? 0)
        if (!Number.isFinite(numberValue)) return '-'
        return numberValue.toFixed(numberValue >= 99 ? 0 : 1) + '%'
      }

      function formatMs(value) {
        const numberValue = Number(value ?? 0)
        if (!Number.isFinite(numberValue)) return '-'
        return Math.round(numberValue) + 'ms'
      }

      function formatCurrency(value) {
        const numberValue = Number(value ?? 0)
        if (!Number.isFinite(numberValue)) return '-'
        return '$' + numberValue.toFixed(numberValue >= 100 ? 0 : 4)
      }

      function formatDateTime(value) {
        if (!value) return '-'
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return String(value)
        return date.toLocaleString()
      }

      function formatDateLabel(value) {
        if (!value) return '-'
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return String(value)
        return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      }

      function formatSuccessRate(total, successful) {
        const totalRequests = Number(total ?? 0)
        const successfulRequests = Number(successful ?? 0)
        return totalRequests > 0 ? formatPercent((successfulRequests / totalRequests) * 100) : '-'
      }

      function emptyState(text) {
        return '<div class="muted-empty">' + escapeHtml(translateExactText(text)) + '</div>'
      }

      function statusClass(tone) {
        if (tone === 'good' || tone === 'bad' || tone === 'warn') {
          return ' ' + tone
        }
        return ''
      }

      function setFooterStatus(element, message, tone) {
        element.textContent = translateExactText(message)
        element.className = 'footer-note' + statusClass(tone)
      }

      function setAppFlash(message, tone) {
        if (!message) {
          elements.appFlash.textContent = ''
          elements.appFlash.className = 'flash hidden'
          return
        }
        elements.appFlash.textContent = translateExactText(message)
        elements.appFlash.className = 'flash' + statusClass(tone)
      }

      function createHttpError(path, response, payloadText, payloadJson) {
        const message = payloadJson?.error?.message || payloadText || path + ' failed'
        const error = new Error(message)
        error.status = response.status
        error.payload = payloadJson
        error.path = path
        return error
      }

      async function requestJson(path, options) {
        const response = await fetch(path, {
          credentials: 'same-origin',
          ...(options ?? {}),
        })
        const raw = await response.text()
        let payload = null
        if (raw) {
          try {
            payload = JSON.parse(raw)
          } catch {
            payload = null
          }
        }
        if (!response.ok) {
          throw createHttpError(path, response, raw, payload)
        }
        return payload
      }

      async function requestWithMeta(path, options) {
        const response = await fetch(path, {
          credentials: 'same-origin',
          ...(options ?? {}),
        })
        const raw = await response.text()
        let payload = null
        if (raw) {
          try {
            payload = JSON.parse(raw)
          } catch {
            payload = null
          }
        }
        if (!response.ok) {
          throw createHttpError(path, response, raw, payload)
        }
        return {
          payload,
          raw,
          headers: Object.fromEntries(response.headers.entries()),
          status: response.status,
          contentType: response.headers.get('content-type') || '',
        }
      }

      function normalizePositiveInteger(value) {
        if (value == null || value === '') return undefined
        const parsed = Number(value)
        if (!Number.isFinite(parsed) || parsed <= 0) {
          throw new Error('Quota values must be positive numbers when provided.')
        }
        return Math.round(parsed)
      }

      function normalizeDateTimeLocal(value) {
        if (!value) return undefined
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) {
          throw new Error('Expiration time must be a valid date.')
        }
        return date.toISOString()
      }

      function readKeyFormPayload(prefix) {
        const label = document.getElementById(prefix + '-label')?.value?.trim() || undefined
        const expiresAt = normalizeDateTimeLocal(document.getElementById(prefix + '-expires')?.value)
        const requestLimit = normalizePositiveInteger(document.getElementById(prefix + '-request-limit')?.value)
        const tokenLimit = normalizePositiveInteger(document.getElementById(prefix + '-token-limit')?.value)
        const rateLimitPerMinute = normalizePositiveInteger(document.getElementById(prefix + '-rate-limit')?.value)
        const role = document.getElementById(prefix + '-role')?.value?.trim() || undefined
        const tenantId = document.getElementById(prefix + '-tenant')?.value?.trim() || undefined
        const payload = { label, expiresAt, role, tenantId }
        if (requestLimit || tokenLimit || rateLimitPerMinute) {
          payload.limits = { requestLimit, tokenLimit, rateLimitPerMinute }
        }
        return payload
      }

      function readPasswordChangeForm(prefix, requireUsername) {
        const username = requireUsername ? (document.getElementById(prefix + '-username')?.value?.trim() || '') : undefined
        const currentPassword = document.getElementById(prefix + '-current')?.value || ''
        const newPassword = document.getElementById(prefix + '-next')?.value || ''
        const confirmPassword = document.getElementById(prefix + '-confirm')?.value || ''
        if (requireUsername && !username) {
          throw new Error('Enter your username first.')
        }
        if (!currentPassword || !newPassword || !confirmPassword) {
          throw new Error('Fill in the current password and both new password fields.')
        }
        if (newPassword !== confirmPassword) {
          throw new Error('The new password confirmation does not match.')
        }
        return { username, currentPassword, newPassword }
      }
      function formatQuotaLabel(quota) {
        if (!quota?.limit) return 'No explicit quota'
        return formatNumber(quota.used) + ' / ' + formatNumber(quota.limit)
      }

      function renderQuota(quota, label) {
        const utilization = Number(quota?.utilization ?? 0)
        return [
          '<div class="quota">',
          '<div class="subtle">' + escapeHtml(label) + '</div>',
          '<div class="name">' + escapeHtml(formatQuotaLabel(quota)) + '</div>',
          '<div class="quota-bar"><span style="width:' + Math.max(0, Math.min(100, utilization)) + '%"></span></div>',
          '<div class="subtle">' + escapeHtml(quota?.remaining == null ? 'Unlimited' : formatNumber(quota.remaining) + ' remaining') + '</div>',
          '</div>',
        ].join('')
      }

      function renderSimpleRows(items, emptyText, renderer) {
        if (!Array.isArray(items) || items.length === 0) {
          return emptyState(emptyText)
        }
        return items.map(renderer).join('')
      }

      function buildMetricRow(title, subtitle, value, badge) {
        return [
          '<div class="list-row">',
          '<div class="list-meta">',
          '<div class="name">' + escapeHtml(title) + '</div>',
          '<div class="subtle">' + escapeHtml(subtitle) + '</div>',
          '</div>',
          '<div style="text-align:right;">',
          badge ? '<div class="subtle">' + escapeHtml(badge) + '</div>' : '',
          '<div class="name" style="margin-top:6px;">' + escapeHtml(value) + '</div>',
          '</div>',
          '</div>',
        ].join('')
      }

      function updateSessionSummary() {
        const principal = state.principal
        elements.currentUser.textContent = principal ? describePrincipal(principal) : '-'
        elements.currentRole.textContent = principal?.role ?? '-'
        elements.currentTenant.textContent = principal?.tenantId ?? 'Unscoped'
        elements.authSummary.textContent = principal
          ? 'Signed in with ' + (principal.method ?? 'session') + ' access.'
          : 'No active dashboard session.'
      }

      function showLogin(message) {
        elements.appShell.classList.add('hidden')
        elements.loginShell.classList.remove('hidden')
        setFooterStatus(elements.loginError, message || '', message ? 'bad' : '')
      }

      function showApp() {
        elements.loginShell.classList.add('hidden')
        elements.appShell.classList.remove('hidden')
      }

      function handleAuthError(error) {
        if (error?.status === 401) {
          state.principal = null
          updateSessionSummary()
          showLogin('Session expired. Please sign in again.')
          return true
        }
        return false
      }

      async function refreshAuth() {
        try {
          const payload = await requestJson('/v1/auth/me')
          state.principal = payload?.principal ?? null
          updateSessionSummary()
          return state.principal
        } catch (error) {
          if (error?.status === 401) {
            state.principal = null
            updateSessionSummary()
            return null
          }
          throw error
        }
      }

      function applyRoleLayout() {
        const role = state.principal?.role ?? 'user'
        for (const button of elements.tabs) {
          const view = button.getAttribute('data-view')
          const allowed = canAccess(role, VIEW_REQUIREMENTS[view] || 'user')
          button.classList.toggle('hidden', !allowed)
        }
        elements.adminBillingSection.classList.toggle('hidden', !canAccess(role, 'admin'))
        if (!canAccess(role, VIEW_REQUIREMENTS[state.currentView] || 'user')) {
          switchView('overview')
        } else {
          switchView(state.currentView)
        }
      }

      function switchView(view) {
        const role = state.principal?.role ?? 'user'
        if (!canAccess(role, VIEW_REQUIREMENTS[view] || 'user')) {
          setAppFlash('This account cannot access the "' + view + '" view.', 'warn')
          return
        }
        state.currentView = view
        for (const panel of elements.viewPanels) {
          panel.classList.toggle('hidden', panel.getAttribute('data-view-panel') !== view)
        }
        for (const button of elements.tabs) {
          button.classList.toggle('active', button.getAttribute('data-view') === view)
        }
      }

      function renderProviderHealth() {
        elements.providerHealthList.innerHTML = renderSimpleRows(state.providerHealth, 'No provider health data yet.', (item) => {
          const successLabel = item.ok ? 'healthy' : 'degraded'
          const latencyLabel = item.latencyMs != null ? formatMs(item.latencyMs) : 'n/a'
          return buildMetricRow(item.provider || 'unknown', (item.detail || 'No detail') + ' | circuit: ' + (item.circuitState || 'closed'), latencyLabel, successLabel)
        })
      }

      function renderOverview() {
        const summary = state.meStats?.summary
        const billing = state.myBilling
        elements.overviewWindow.textContent = billing?.window?.label ? billing.window.label + ' | personal requests, quota usage, and provider health' : 'Current month summary and your active session health.'
        elements.overviewLastUpdated.textContent = 'Updated ' + new Date().toLocaleString()
        elements.overviewRequests.textContent = formatNumber(summary?.totalRequests)
        elements.overviewSuccess.textContent = formatSuccessRate(summary?.totalRequests, summary?.successfulRequests)
        elements.overviewTokens.textContent = formatNumber(billing?.summary?.totalTokens ?? summary?.totalTokens)
        elements.overviewCost.textContent = formatCurrency(billing?.summary?.totalCostUsd)
        elements.overviewFailed.textContent = formatNumber(summary?.failedRequests)
        elements.overviewStreaming.textContent = formatNumber(summary?.streamingRequests)
        elements.overviewLatency.textContent = formatMs(summary?.averageDurationMs)

        elements.myProviderList.innerHTML = renderSimpleRows(summary?.providers || [], 'No personal provider usage yet.', (item) =>
          buildMetricRow(item.provider || 'unknown', formatNumber(item.successCount) + ' success | ' + formatNumber(item.failureCount) + ' failures', formatNumber(item.count), 'requests')
        )

        elements.myErrorList.innerHTML = renderSimpleRows(summary?.errorCategories || [], 'No recent errors recorded.', (item) =>
          buildMetricRow(item.category, 'Requests that ended in this category', formatNumber(item.count), 'errors')
        )

        const apiKeys = Array.isArray(billing?.apiKeys) ? billing.apiKeys : []
        const quotaRows = []
        for (const item of apiKeys) {
          quotaRows.push([
            '<div class="list-row">',
            '<div style="flex:1;">',
            '<div class="name">' + escapeHtml(item.label || item.apiKeyId || 'API key') + '</div>',
            '<div style="margin-top:10px;">' + renderQuota(item.requestQuota, 'Request quota') + '</div>',
            '<div style="margin-top:10px;">' + renderQuota(item.tokenQuota, 'Token quota') + '</div>',
            item.runtime ? '<div class="subtle" style="margin-top:10px;">Rate window: ' + escapeHtml(formatNumber(item.runtime.rateWindowCount)) + ' req/min</div>' : '',
            '</div>',
            '</div>',
          ].join(''))
        }
        elements.quotaList.innerHTML = quotaRows.length > 0 ? quotaRows.join('') : emptyState('Create an API key to see key-level quota tracking here.')
        renderProviderHealth()
      }
      function renderMyKeys() {
        const keys = Array.isArray(state.myKeys) ? state.myKeys : []
        const now = Date.now()
        const expiringSoon = keys.filter((item) => item.expiresAt && (new Date(item.expiresAt).getTime() - now) <= (7 * 24 * 60 * 60 * 1000) && (new Date(item.expiresAt).getTime() - now) > 0).length
        const limited = keys.filter((item) => item.limits && (item.limits.requestLimit || item.limits.tokenLimit || item.limits.rateLimitPerMinute)).length
        elements.myKeysActive.textContent = formatNumber(keys.filter((item) => !item.disabled).length)
        elements.myKeysRevoked.textContent = formatNumber(keys.filter((item) => item.disabled).length)
        elements.myKeysExpiring.textContent = formatNumber(expiringSoon)
        elements.myKeysLimited.textContent = formatNumber(limited)

        elements.myKeysList.innerHTML = renderSimpleRows(keys, 'No API keys created yet.', (item) => {
          const quotaText = item.limits
            ? [
              item.limits.requestLimit ? 'requests ' + formatNumber(item.limits.requestLimit) : null,
              item.limits.tokenLimit ? 'tokens ' + formatNumber(item.limits.tokenLimit) : null,
              item.limits.rateLimitPerMinute ? 'rate ' + formatNumber(item.limits.rateLimitPerMinute) + '/min' : null,
            ].filter(Boolean).join(' | ')
            : 'No custom quotas'
          const expiresLabel = item.expiresAt ? 'Expires ' + formatDateTime(item.expiresAt) : 'No expiry'
          return [
            '<div class="list-row">',
            '<div class="list-meta" style="flex:1;">',
            '<div class="name">' + escapeHtml(item.label || item.keyPrefix) + '</div>',
            '<div class="subtle">' + escapeHtml(item.keyPrefix) + ' | role ' + escapeHtml(item.role || '-') + '</div>',
            '<div class="subtle">' + escapeHtml(quotaText) + '</div>',
            '<div class="subtle">Created ' + escapeHtml(formatDateTime(item.createdAt)) + '</div>',
            '<div class="subtle">' + escapeHtml(expiresLabel) + '</div>',
            '</div>',
            '<div style="text-align:right;">',
            '<div class="badge ' + (item.disabled ? 'bad' : 'good') + '">' + escapeHtml(item.disabled ? 'revoked' : 'active') + '</div>',
            '<div class="actions" style="justify-content:flex-end; margin-top:10px;">',
            item.disabled ? '' : '<button class="ghost" data-my-key-action="revoke" data-key-id="' + escapeHtml(item.id) + '" type="button">Revoke</button>',
            '<button class="danger" data-my-key-action="delete" data-key-id="' + escapeHtml(item.id) + '" type="button">Delete</button>',
            '</div>',
            '</div>',
            '</div>',
          ].join('')
        })
      }

      function renderBilling() {
        const report = state.myBilling
        const summary = report?.summary
        elements.billingWindowLabel.textContent = report?.window?.label ? report.window.label + ' | current month usage by model, key, and provider' : 'Current month usage by model, key, and provider'
        elements.billingRequests.textContent = formatNumber(summary?.totalRequests)
        elements.billingSuccess.textContent = formatSuccessRate(summary?.totalRequests, summary?.successfulRequests)
        elements.billingTokens.textContent = formatNumber(summary?.totalTokens)
        elements.billingCost.textContent = formatCurrency(summary?.totalCostUsd)

        elements.billingModelsList.innerHTML = renderSimpleRows(report?.models || [], 'No model billing yet.', (item) =>
          buildMetricRow(item.model, (item.provider || 'unknown') + ' | ' + formatNumber(item.totalRequests) + ' requests', formatCurrency(item.totalCostUsd), formatNumber(item.totalTokens) + ' tokens')
        )
        elements.billingProvidersList.innerHTML = renderSimpleRows(report?.providers || [], 'No provider billing yet.', (item) =>
          buildMetricRow(item.provider, formatNumber(item.totalRequests) + ' requests | ' + formatSuccessRate(item.totalRequests, item.successfulRequests), formatCurrency(item.totalCostUsd), formatNumber(item.totalTokens) + ' tokens')
        )
        elements.billingApiKeysList.innerHTML = renderSimpleRows(report?.apiKeys || [], 'No API key billing yet.', (item) => {
          const runtime = item.runtime ? ' | current minute ' + formatNumber(item.runtime.rateWindowCount) + ' req' : ''
          return [
            '<div class="list-row">',
            '<div class="list-meta" style="flex:1;">',
            '<div class="name">' + escapeHtml(item.label || item.apiKeyId) + '</div>',
            '<div class="subtle">' + escapeHtml(formatNumber(item.totalRequests) + ' requests | ' + formatNumber(item.totalTokens) + ' tokens' + runtime) + '</div>',
            '</div>',
            '<div class="name">' + escapeHtml(formatCurrency(item.totalCostUsd)) + '</div>',
            '</div>',
          ].join('')
        })

        if (canAccess(state.principal?.role, 'admin')) {
          const adminReport = state.adminBilling
          const adminSummary = adminReport?.summary
          elements.adminBillingRequests.textContent = formatNumber(adminSummary?.totalRequests)
          elements.adminBillingSuccess.textContent = formatSuccessRate(adminSummary?.totalRequests, adminSummary?.successfulRequests)
          elements.adminBillingTokens.textContent = formatNumber(adminSummary?.totalTokens)
          elements.adminBillingCost.textContent = formatCurrency(adminSummary?.totalCostUsd)
          elements.adminBillingTenantsList.innerHTML = renderSimpleRows(adminReport?.tenants || [], 'No tenant billing yet.', (item) =>
            buildMetricRow(item.tenantId, formatNumber(item.totalRequests) + ' requests | ' + formatNumber(item.totalTokens) + ' tokens', formatCurrency(item.totalCostUsd), item.requestQuota?.limit ? formatPercent(item.requestQuota.utilization || 0) : 'quota open')
          )
          elements.adminBillingApiKeysList.innerHTML = renderSimpleRows(adminReport?.apiKeys || [], 'No global API key billing yet.', (item) =>
            buildMetricRow(item.label || item.apiKeyId, (item.username || 'unknown user') + ' | ' + formatNumber(item.totalRequests) + ' requests', formatCurrency(item.totalCostUsd), item.requestQuota?.limit ? formatPercent(item.requestQuota.utilization || 0) : 'quota open')
          )
        }
      }

      function renderFiles() {
        elements.filesList.innerHTML = renderSimpleRows(state.files, 'No files uploaded yet.', (item) => {
          const detail = [item.purpose || 'unknown purpose', formatNumber(item.bytes) + ' bytes', 'Created ' + formatDateTime(item.created_at)].join(' | ')
          return [
            '<div class="list-row">',
            '<div class="list-meta" style="flex:1;">',
            '<div class="name">' + escapeHtml(item.filename || item.id) + '</div>',
            '<div class="subtle">' + escapeHtml(detail) + '</div>',
            '<div class="subtle">' + escapeHtml(item.id) + '</div>',
            '</div>',
            '<div class="actions" style="justify-content:flex-end;">',
            '<button class="ghost" data-file-action="download" data-file-id="' + escapeHtml(item.id) + '" type="button">Download</button>',
            '<button class="danger" data-file-action="delete" data-file-id="' + escapeHtml(item.id) + '" type="button">Delete</button>',
            '</div>',
            '</div>',
          ].join('')
        })
      }

      function buildStartupSteps() {
        const health = state.health || {}
        const auth = health.auth || {}
        const authStore = auth.authStore || {}
        const providerHealth = Array.isArray(state.providerHealth) ? state.providerHealth : []
        const healthyProviders = providerHealth.filter((item) => item.ok).length
        const providerSummary = providerHealth.length
          ? healthyProviders + '/' + providerHealth.length + ' providers healthy'
          : 'Provider health becomes more useful after you sign in and refresh.'
        const accessUrl = health.deployment?.publicBaseUrl || health.deployment?.access?.[0] || 'Local-only access right now.'
        return [
          { tone: accessUrl && accessUrl !== 'Local-only access right now.' ? 'good' : 'warn', title: 'Reach the gateway', detail: 'Current access target: ' + accessUrl },
          { tone: Number(authStore.userCount || 0) > 0 ? 'good' : 'warn', title: 'Dashboard users', detail: Number(authStore.userCount || 0) > 0 ? formatNumber(authStore.userCount) + ' stored dashboard user(s) are ready.' : 'No stored dashboard users detected yet. Seed an admin before handing the dashboard to other users.' },
          { tone: authStore.bootstrapAdminPasswordFile ? 'good' : 'warn', title: 'Bootstrap password file', detail: authStore.bootstrapAdminPasswordFile ? 'Initial admin password file: ' + authStore.bootstrapAdminPasswordFile : 'Bootstrap password file path has not been published yet.' },
          { tone: providerHealth.length === 0 ? 'warn' : (healthyProviders > 0 ? 'good' : 'bad'), title: 'Provider readiness', detail: providerSummary },
          { tone: health.requestLog?.kind ? 'good' : 'warn', title: 'Log backend', detail: health.requestLog?.kind ? 'Request logs currently use ' + health.requestLog.kind + '.' : 'Request log backend has not been detected yet.' },
        ]
      }

      function renderStartupGuide() {
        const health = state.health || {}
        const auth = health.auth || {}
        const authStore = auth.authStore || {}
        const accessUrl = health.deployment?.publicBaseUrl || health.deployment?.access?.[0] || '-'
        const authMode = auth.enabled ? (auth.dashboardBasicEnabled ? 'Session + Basic' : 'Session') : 'Open / bootstrap'
        const summaryTone = Number(authStore.userCount || 0) > 0 ? 'good' : 'warn'
        const summaryText = Number(authStore.userCount || 0) > 0
          ? 'The gateway is ready for sign-in, model testing, and key management.'
          : 'This deployment still looks like a fresh install. Review auth, provider keys, and public access before rollout.'
        const rows = buildStartupSteps().map((step) => [
          '<div class="wizard-step ' + step.tone + '">',
          '<div class="badge ' + step.tone + '">' + escapeHtml(step.tone === 'good' ? 'ready' : step.tone === 'bad' ? 'attention' : 'check') + '</div>',
          '<div class="name">' + escapeHtml(step.title) + '</div>',
          '<div class="subtle">' + escapeHtml(step.detail) + '</div>',
          '</div>',
        ].join('')).join('')
        elements.loginHealthSummary.textContent = summaryText
        elements.loginServiceName.textContent = health.service || '-'
        elements.loginAuthMode.textContent = authMode
        elements.loginAccessUrl.textContent = accessUrl
        elements.loginLogStore.textContent = health.requestLog?.kind || '-'
        elements.loginStartupList.innerHTML = rows
        if (elements.startupGuidePanel) {
          elements.startupGuideSummary.textContent = summaryText
          elements.startupGuideState.textContent = summaryTone === 'good' ? 'deployment ready' : 'setup recommended'
          elements.startupGuideAccess.textContent = accessUrl
          elements.startupGuideAuth.textContent = Number(authStore.userCount || 0) > 0 ? formatNumber(authStore.userCount) + ' user(s)' : 'No stored users'
          elements.startupGuideList.innerHTML = rows
        }
      }

      function syncModelSelectors(preferredModel) {
        const models = Array.isArray(state.catalog.models) ? state.catalog.models : []
        const selects = [elements.testModel, elements.routeModel].filter(Boolean)
        for (const select of selects) {
          const currentValue = preferredModel || select.value
          const options = models.length
            ? models.map((item) => '<option value="' + escapeHtml(item.id) + '">' + escapeHtml(item.id + (item.available ? '' : ' (unavailable)')) + '</option>').join('')
            : '<option value="">No models available</option>'
          select.innerHTML = options
          if (currentValue && models.some((item) => item.id === currentValue)) select.value = currentValue
        }
      }

      function renderModelTest() {
        syncModelSelectors()
        elements.modelTestCatalog.innerHTML = renderSimpleRows(state.catalog.models || [], 'No visible models yet.', (item) => buildMetricRow(item.id, (item.provider || 'unknown') + ' | ' + (item.family || 'chat'), item.available ? 'available' : 'unavailable', (item.capabilities || []).join(', ')))
        const result = state.modelTest
        elements.testRouteModel.textContent = result?.routeModel || '-'
        elements.testRouteProvider.textContent = result?.routeProvider || '-'
        elements.testSelectionMode.textContent = result?.selectionMode || '-'
        elements.modelTestMeta.textContent = result?.meta || 'No test run yet.'
        elements.modelTestBadges.innerHTML = result?.badges?.map((item) => '<div class="badge ' + escapeHtml(item.tone || '') + '">' + escapeHtml(item.label) + '</div>').join('') || ''
        elements.modelTestOutput.textContent = result?.output || 'No test run yet.'
      }

      function renderRouteDebug() {
        syncModelSelectors()
        const preview = state.routeDebug
        elements.routeSelectedModel.textContent = preview?.route?.selectedModel || '-'
        elements.routeSelectedProvider.textContent = preview?.route?.provider || '-'
        elements.routeSelectionMode.textContent = preview?.route?.explanation?.request?.selectionMode || '-'
        elements.routeFallbackList.innerHTML = renderSimpleRows(preview?.route?.fallbackModels || [], 'No fallback models were included in the last preview.', (item) => buildMetricRow(item.model, 'Fallback provider ' + (item.provider || 'unknown'), item.provider || '-', 'fallback'))
        elements.routeReasonsList.innerHTML = renderSimpleRows(preview?.route?.explanation?.request?.selectionReasons || [], 'No route reasons logged in the last preview.', (item) => buildMetricRow(item, 'Router explanation signal', 'active', 'reason'))
        elements.routeExplanationOutput.textContent = preview ? JSON.stringify(preview, null, 2) : 'No route preview yet.'
        elements.routeVisibleModelsList.innerHTML = renderSimpleRows(preview?.visible?.models || state.catalog.models || [], 'No visible models yet.', (item) => buildMetricRow(item.id || item.model, (item.provider || 'unknown') + ' | ' + ((item.capabilities || []).join(', ') || 'no capabilities'), item.available ? 'available' : 'unavailable', item.family || 'model'))
        elements.routeVisibleProvidersList.innerHTML = renderSimpleRows(preview?.visible?.providers || state.catalog.providers || [], 'No visible providers yet.', (item) => buildMetricRow(item.id || item.provider, item.displayName || item.type || 'provider', item.enabled ? 'enabled' : 'configured', item.health?.ok ? 'healthy' : (item.health?.detail || 'health unknown')))
      }

      function renderOperations() {
        const models = state.operations.models || []
        const totalRequests = models.reduce((sum, item) => sum + Number(item.totalRequests || 0), 0)
        const successfulRequests = models.reduce((sum, item) => sum + Number(item.successfulRequests || 0), 0)
        const weightedLatency = models.reduce((sum, item) => sum + (Number(item.averageDurationMs || 0) * Number(item.totalRequests || 0)), 0)
        const averageLatency = totalRequests > 0 ? weightedLatency / totalRequests : 0
        const healthyProviders = (state.providerHealth || []).filter((item) => item.ok && item.circuitState !== 'open').length
        const alertCount = (state.operations.alerts || []).length

        elements.operationsRequests.textContent = formatNumber(totalRequests)
        elements.operationsSuccess.textContent = formatSuccessRate(totalRequests, successfulRequests)
        elements.operationsLatency.textContent = formatMs(averageLatency)
        elements.operationsProviders.textContent = formatNumber(healthyProviders)
        elements.operationsStatus.textContent = 'Updated ' + new Date().toLocaleString() + (alertCount ? ' | ' + alertCount + ' active alerts' : ' | no active alerts')
        elements.serviceName.textContent = state.health?.service || 'modelbank-gateway'
        elements.modelsPath.textContent = state.health?.modelsFile || '-'
        elements.providersPath.textContent = state.health?.providersFile || '-'
        elements.logStoreKind.textContent = state.health?.requestLog?.kind || '-'
        elements.accessUrl.textContent = state.health?.deployment?.publicBaseUrl || state.health?.deployment?.access?.[0] || '-'

        elements.modelsList.innerHTML = renderSimpleRows(models, 'No model stats yet.', (item) => buildMetricRow(item.model, formatPercent((Number(item.successfulRequests || 0) / Math.max(1, Number(item.totalRequests || 1))) * 100) + ' success | ' + formatMs(item.averageDurationMs), formatNumber(item.totalRequests), 'requests'))
        elements.tenantsList.innerHTML = renderSimpleRows(state.operations.tenants || [], 'No tenant stats yet.', (item) => buildMetricRow(item.tenantId || 'anonymous', formatPercent((Number(item.successfulRequests || 0) / Math.max(1, Number(item.totalRequests || 1))) * 100) + ' success', formatNumber(item.totalRequests), formatMs(item.averageDurationMs)))
        elements.endpointsList.innerHTML = renderSimpleRows(state.operations.endpoints || [], 'No endpoint stats yet.', (item) => buildMetricRow(item.endpoint, formatPercent((Number(item.successfulRequests || 0) / Math.max(1, Number(item.totalRequests || 1))) * 100) + ' success', formatNumber(item.totalRequests), formatMs(item.averageDurationMs)))
        elements.providerUsageList.innerHTML = renderSimpleRows(state.operations.providers || [], 'No provider traffic yet.', (item) => buildMetricRow(item.provider || 'unknown', formatPercent((Number(item.successfulRequests || 0) / Math.max(1, Number(item.totalRequests || 1))) * 100) + ' success', formatNumber(item.totalRequests), formatMs(item.averageDurationMs)))
        elements.operationsAlertsList.innerHTML = renderSimpleRows(state.operations.alerts || [], 'No active alerts in this time window.', (item) => buildMetricRow(item.title, item.message, String(item.value), item.severity.toUpperCase() + ' | threshold ' + item.threshold))
        elements.operationsErrorsList.innerHTML = renderSimpleRows(state.operations.errors || [], 'No repeated errors in this time window.', (item) => buildMetricRow(item.message, (item.endpoint || '-') + ' | ' + (item.model || '-') + ' | ' + (item.provider || 'unknown'), formatNumber(item.count), item.errorCategory + ' | last ' + formatDateTime(item.lastSeenAt)))
        elements.operationsSlowList.innerHTML = renderSimpleRows(state.operations.slowRequests || [], 'No slow requests crossed the current threshold.', (item) => buildMetricRow(item.endpoint, (item.model || '-') + ' | ' + (item.provider || 'unknown') + ' | ' + (item.username || item.tenantId || 'anonymous'), formatMs(item.durationMs), item.success ? 'ok' : (item.errorCategory || 'failed')))
        elements.operationsSlaList.innerHTML = renderSimpleRows(state.operations.providerSla || [], 'No provider SLA data yet.', (item) => buildMetricRow(item.provider || 'unknown', formatPercent(item.successRate) + ' success | p95 ' + formatMs(item.p95DurationMs), formatNumber(item.totalRequests), item.uptimeStatus + ' | slow ' + formatNumber(item.slowRequestCount)))
        elements.operationsRoutesList.innerHTML = renderSimpleRows(state.operations.routes || [], 'No route audit records yet.', (item) => buildMetricRow(item.endpoint, (item.routeSelectionMode || 'unknown') + ' | ' + (item.routeStrategy || 'runtime') + ' | ' + (item.attempts?.length || 0) + ' attempts', item.provider || item.model || '-', (item.routeReasons && item.routeReasons.length ? item.routeReasons.join(' | ') : 'no reasons logged')))

        const dailyItems = state.operations.daily || []
        if (!dailyItems.length) {
          elements.dailyChart.innerHTML = emptyState('No daily traffic data yet.')
        } else {
          const grouped = new Map()
          for (const item of dailyItems) {
            grouped.set(item.date, (grouped.get(item.date) || 0) + Number(item.totalRequests || 0))
          }
          const rows = Array.from(grouped.entries()).sort((left, right) => left[0].localeCompare(right[0])).slice(-10)
          const peak = Math.max.apply(null, rows.map((item) => item[1]).concat([1]))
          elements.dailyChart.innerHTML = rows.map((entry) => [
            '<div class="chart-col">',
            '<div class="subtle">' + escapeHtml(formatNumber(entry[1])) + '</div>',
            '<div class="chart-bar" style="height:' + Math.max(8, Math.round((entry[1] / peak) * 180)) + 'px"></div>',
            '<div class="chart-label">' + escapeHtml(formatDateLabel(entry[0])) + '</div>',
            '</div>',
          ].join('')).join('')
        }
      }
      function renderConfigPreview(target, label, preview) {
        if (!preview) {
          target.innerHTML = '<div class="name">' + escapeHtml(label) + '</div>' + emptyState('No preview yet.')
          return
        }
        target.innerHTML = [
          '<div class="name">' + escapeHtml(label) + '</div>',
          '<div class="subtle">' + escapeHtml(preview.changed ? 'changed' : 'unchanged') + '</div>',
          '<div class="subtle">' + escapeHtml(preview.summary || 'No summary') + '</div>',
          '<pre>' + escapeHtml(preview.diff || 'No diff') + '</pre>',
        ].join('')
      }

      function renderConfigHistory() {
        elements.configHistoryList.innerHTML = renderSimpleRows(state.configHistory, 'No config history yet.', (item) => [
          '<div class="list-row ' + (state.selectedHistoryId === item.id ? 'selected' : '') + '">',
          '<button class="ghost click-row" data-history-id="' + escapeHtml(item.id) + '" type="button">',
          '<div class="list-meta">',
          '<div class="name">' + escapeHtml(item.action || 'change') + '</div>',
          '<div class="subtle">' + escapeHtml(item.summary || '-') + '</div>',
          '<div class="subtle">' + escapeHtml(formatDateTime(item.createdAt)) + (item.actor ? ' | ' + escapeHtml(item.actor) : '') + '</div>',
          '</div>',
          '</button>',
          '</div>',
        ].join(''))

        const detail = state.configHistoryDetail
        if (!detail) {
          elements.configHistoryDetail.innerHTML = emptyState('Select a history entry to inspect the snapshot and rollback diff.')
          return
        }

        const entry = detail.entry || {}
        const snapshot = detail.snapshot || {}
        const comparison = detail.comparison?.files || {}
        elements.configHistoryDetail.innerHTML = [
          '<div class="stack">',
          '<div><div class="eyebrow">History Detail</div><h3 style="margin-top:12px;">' + escapeHtml(entry.action || 'change') + '</h3><p class="subtle" style="margin-top:8px;">' + escapeHtml(formatDateTime(entry.createdAt)) + (entry.actor ? ' | ' + escapeHtml(entry.actor) : '') + '</p><p class="subtle" style="margin-top:8px;">' + escapeHtml(snapshot.summary || entry.summary || '-') + '</p></div>',
          '<div class="diff-card"><div class="name">Environment Keys</div><div class="subtle">' + escapeHtml((snapshot.envKeys || []).join(', ') || 'None') + '</div></div>',
          '<div class="diff-card"><div class="name">Models</div><div class="subtle">' + escapeHtml((snapshot.models || []).join(', ') || 'None') + '</div></div>',
          '<div class="diff-card"><div class="name">Providers</div><div class="subtle">' + escapeHtml((snapshot.providers || []).join(', ') || 'None') + '</div></div>',
          '<div class="diff-card"><div class="name">Env Diff</div><div class="subtle">' + escapeHtml(comparison.env?.summary || '-') + '</div><pre>' + escapeHtml(comparison.env?.diff || '-') + '</pre></div>',
          '<div class="diff-card"><div class="name">Models Diff</div><div class="subtle">' + escapeHtml(comparison.models?.summary || '-') + '</div><pre>' + escapeHtml(comparison.models?.diff || '-') + '</pre></div>',
          '<div class="diff-card"><div class="name">Providers Diff</div><div class="subtle">' + escapeHtml(comparison.providers?.summary || '-') + '</div><pre>' + escapeHtml(comparison.providers?.diff || '-') + '</pre></div>',
          '<div class="actions"><button class="danger" data-history-action="rollback" data-history-id="' + escapeHtml(entry.id || '') + '" type="button">Rollback To This Version</button></div>',
          '</div>',
        ].join('')
      }

      function renderConfig() {
        if (!state.config) return
        elements.envConfigPath.textContent = state.config.paths?.envFile || '-'
        elements.modelsConfigPathEditor.textContent = state.config.paths?.modelsFile || '-'
        elements.providersConfigPathEditor.textContent = state.config.paths?.providersFile || '-'
        if (typeof state.config.files?.env === 'string' && document.activeElement !== elements.envEditor) {
          elements.envEditor.value = state.config.files.env
        }
        if (typeof state.config.files?.models === 'string' && document.activeElement !== elements.modelsEditor) {
          elements.modelsEditor.value = state.config.files.models
        }
        if (typeof state.config.files?.providers === 'string' && document.activeElement !== elements.providersEditor) {
          elements.providersEditor.value = state.config.files.providers
        }
        renderConfigPreview(elements.envPreview, 'Environment', state.config.preview?.env)
        renderConfigPreview(elements.modelsPreview, 'Models', state.config.preview?.models)
        renderConfigPreview(elements.providersPreview, 'Providers', state.config.preview?.providers)
        renderConfigHistory()
      }

      function renderUsers() {
        elements.usersList.innerHTML = renderSimpleRows(state.users, 'No users yet.', (user) => [
          '<div class="list-row ' + (state.selectedUserId === user.id ? 'selected' : '') + '">',
          '<button class="ghost click-row" data-user-id="' + escapeHtml(user.id) + '" type="button">',
          '<div class="list-meta">',
          '<div class="name">' + escapeHtml(user.displayName || user.username) + '</div>',
          '<div class="subtle">' + escapeHtml(user.username) + ' | ' + escapeHtml(user.role) + '</div>',
          '<div class="subtle">' + escapeHtml((user.tenantId || 'Unscoped') + ' | ' + (user.apiKeys?.length || 0) + ' keys') + '</div>',
          '</div>',
          '</button>',
          '</div>',
        ].join(''))

        if (!state.selectedUserDetail) {
          elements.userDetail.innerHTML = emptyState('Select a user to view detail, update role, or manage keys.')
          return
        }

        const user = state.selectedUserDetail
        const usage = state.selectedUserUsage
        elements.userDetail.innerHTML = [
          '<div class="stack">',
          '<div class="panel-header"><div><h3>' + escapeHtml(user.displayName || user.username) + '</h3><p>' + escapeHtml(user.username) + ' | created ' + escapeHtml(formatDateTime(user.createdAt)) + '</p></div><div class="user-status-chip">' + escapeHtml(user.disabled ? 'disabled' : 'active') + '</div></div>',
          '<form class="compact-form" id="user-update-form">',
          '<div class="form-grid"><label class="field"><span>Display Name</span><input id="selected-user-display-name" value="' + escapeHtml(user.displayName || '') + '" /></label><label class="field"><span>Tenant</span><input id="selected-user-tenant" value="' + escapeHtml(user.tenantId || '') + '" /></label></div>',
          '<div class="form-grid"><label class="field"><span>Role</span><select id="selected-user-role"><option value="user"' + (user.role === 'user' ? ' selected' : '') + '>User</option><option value="operator"' + (user.role === 'operator' ? ' selected' : '') + '>Operator</option><option value="admin"' + (user.role === 'admin' ? ' selected' : '') + '>Admin</option></select></label><label class="field"><span>New Password (optional)</span><input id="selected-user-password" type="password" /></label></div>',
          '<label class="field"><span><input id="selected-user-disabled" type="checkbox"' + (user.disabled ? ' checked' : '') + ' style="width:auto; margin-right:8px;" /> Disabled</span></label>',
          '<div class="actions"><button id="save-user-button" type="submit">Save User</button></div>',
          '</form>',
          '<div class="footer-note" id="user-detail-status">Update role, tenant, disabled state, or rotate the password.</div>',
          '<div class="metric-grid"><div class="metric-card"><div class="subtle">Requests</div><div class="value">' + escapeHtml(formatNumber(usage?.totalRequests)) + '</div></div><div class="metric-card"><div class="subtle">Success Rate</div><div class="value">' + escapeHtml(formatSuccessRate(usage?.totalRequests, usage?.successfulRequests)) + '</div></div><div class="metric-card"><div class="subtle">Tokens</div><div class="value">' + escapeHtml(formatNumber(usage?.totalTokens)) + '</div></div><div class="metric-card"><div class="subtle">Latency</div><div class="value">' + escapeHtml(formatMs(usage?.averageDurationMs)) + '</div></div></div>',
          '<div class="user-key-layout">',
          '<div class="diff-card"><div class="name">Create Managed Key</div><form class="compact-form" id="admin-key-form"><div class="form-grid"><label class="field"><span>Label</span><input id="admin-key-label" /></label><label class="field"><span>Expires At</span><input id="admin-key-expires" type="datetime-local" /></label></div><div class="form-grid"><label class="field"><span>Role</span><select id="admin-key-role"><option value="">Inherit user role</option><option value="user">User</option><option value="operator">Operator</option><option value="admin">Admin</option></select></label><label class="field"><span>Tenant Override</span><input id="admin-key-tenant" value="' + escapeHtml(user.tenantId || '') + '" /></label></div><div class="form-grid"><label class="field"><span>Request Limit</span><input id="admin-key-request-limit" type="number" min="1" /></label><label class="field"><span>Token Limit</span><input id="admin-key-token-limit" type="number" min="1" /></label></div><label class="field"><span>Rate Limit / Minute</span><input id="admin-key-rate-limit" type="number" min="1" /></label><button id="create-admin-key-button" type="submit">Create Key</button></form><div class="footer-note" id="admin-key-status">Issue a key scoped to the selected user.</div><div class="secret-box hidden" id="admin-key-secret-box"><div class="subtle">Copy this secret now.</div><div class="name" id="admin-key-secret"></div></div></div>',
          '<div class="diff-card"><div class="name">User Keys</div><div class="list" id="admin-user-keys-list">' + renderSimpleRows(user.apiKeys || [], 'This user has no API keys yet.', (item) => ['<div class="list-row"><div class="list-meta" style="flex:1;"><div class="name">' + escapeHtml(item.label || item.keyPrefix) + '</div><div class="subtle key-meta-line">' + escapeHtml(item.keyPrefix) + ' | ' + escapeHtml(item.role || '-') + '</div></div><div class="actions key-actions" style="text-align:right;">' + (item.disabled ? '' : '<button class="ghost" data-admin-key-action="revoke" data-key-id="' + escapeHtml(item.id) + '" type="button">Revoke</button>') + '<button class="danger" data-admin-key-action="delete" data-key-id="' + escapeHtml(item.id) + '" type="button">Delete</button></div></div>'].join('')) + '</div></div>',
          '</div>',
          '</div>',
        ].join('')
      }
      async function loadHealth() {
        state.health = await requestJson('/health')
      }

      async function loadProviderHealth() {
        const payload = await requestJson('/v1/providers/health')
        state.providerHealth = payload?.data || []
        renderProviderHealth()
      }

      async function loadMyStats() {
        state.meStats = await requestJson('/v1/me/stats')
        renderOverview()
      }

      async function loadMyKeys() {
        const payload = await requestJson('/v1/me/keys')
        state.myKeys = payload?.data || []
        renderMyKeys()
      }

      async function loadMyBilling() {
        state.myBilling = await requestJson('/v1/me/billing')
        renderOverview()
        renderBilling()
      }

      function getFromDate(days) {
        const end = new Date()
        const start = new Date(end)
        start.setDate(start.getDate() - Number(days || 7))
        return start.toISOString()
      }

      async function loadFiles() {
        const purpose = elements.filesPurposeFilter?.value ? '?purpose=' + encodeURIComponent(elements.filesPurposeFilter.value) : ''
        const payload = await requestJson('/v1/files' + purpose)
        state.files = payload?.data || []
        renderFiles()
      }

      async function loadCatalog() {
        const payloads = await Promise.all([
          requestJson('/v1/models/available'),
          requestJson('/v1/providers'),
        ])
        state.catalog = { models: payloads[0]?.data || [], providers: payloads[1]?.data || [] }
        renderModelTest()
        renderRouteDebug()
      }

      async function loadPublicStartupStatus() {
        try { state.health = await requestJson('/health') } catch (error) { state.publicStartup.healthError = error?.message || String(error) }
        try {
          const providerPayload = await requestJson('/v1/providers/health')
          state.providerHealth = providerPayload?.data || state.providerHealth
        } catch {}
        state.publicStartup.loaded = true
        renderStartupGuide()
      }

      async function loadOperations() {
        const from = encodeURIComponent(getFromDate(elements.operationsRangeSelect.value))
        const payloads = await Promise.all([
          requestJson('/v1/stats/models?from=' + from),
          requestJson('/v1/stats/models/daily?from=' + from),
          requestJson('/v1/stats/tenants?from=' + from),
          requestJson('/v1/stats/endpoints?from=' + from),
          requestJson('/v1/stats/providers?from=' + from),
          requestJson('/v1/observability/alerts?from=' + from),
          requestJson('/v1/observability/errors?from=' + from),
          requestJson('/v1/observability/slow-requests?from=' + from),
          requestJson('/v1/observability/providers?from=' + from),
          requestJson('/v1/observability/routes?from=' + from),
        ])
        state.operations = {
          models: payloads[0]?.data || [],
          daily: payloads[1]?.data || [],
          tenants: payloads[2]?.data || [],
          endpoints: payloads[3]?.data || [],
          providers: payloads[4]?.data || [],
          alerts: payloads[5]?.data || [],
          errors: payloads[6]?.data || [],
          slowRequests: payloads[7]?.data || [],
          providerSla: payloads[8]?.data || [],
          routes: payloads[9]?.data || [],
        }
        renderOperations()
      }

      async function loadConfig() {
        const payload = await requestJson('/v1/config')
        state.config = { ...payload, preview: payload?.preview || null }
        state.configHistory = payload?.history || []
        if (!state.selectedHistoryId && state.configHistory.length > 0) {
          state.selectedHistoryId = state.configHistory[0].id
          await loadConfigHistoryDetail(state.selectedHistoryId)
        } else {
          renderConfig()
        }
      }

      async function loadConfigHistoryDetail(id) {
        if (!id) {
          state.selectedHistoryId = null
          state.configHistoryDetail = null
          renderConfig()
          return
        }
        state.selectedHistoryId = id
        state.configHistoryDetail = await requestJson('/v1/config/history/' + encodeURIComponent(id))
        renderConfig()
      }

      async function loadUsersList() {
        const payload = await requestJson('/v1/admin/users')
        state.users = payload?.data || []
        if (!state.selectedUserId && state.users.length > 0) {
          state.selectedUserId = state.users[0].id
        }
        renderUsers()
      }

      async function loadSelectedUserDetail() {
        if (!state.selectedUserId) {
          state.selectedUserDetail = null
          state.selectedUserUsage = null
          renderUsers()
          return
        }
        const payload = await requestJson('/v1/admin/users/' + encodeURIComponent(state.selectedUserId))
        state.selectedUserDetail = payload?.user || null
        state.selectedUserUsage = payload?.usage || null
        renderUsers()
      }

      async function loadAdminBilling() {
        state.adminBilling = await requestJson('/v1/admin/billing')
        renderBilling()
      }

      async function refreshAllData() {
        setAppFlash('', '')
        elements.refreshAllButton.disabled = true
        const role = state.principal?.role || 'user'
        const loaders = [
          { label: 'gateway health', fn: loadHealth },
          { label: 'provider health', fn: loadProviderHealth },
          { label: 'catalog', fn: loadCatalog },
          { label: 'personal stats', fn: loadMyStats },
          { label: 'my api keys', fn: loadMyKeys },
          { label: 'personal billing', fn: loadMyBilling },
          { label: 'files', fn: loadFiles },
        ]
        if (canAccess(role, 'operator')) loaders.push({ label: 'operations', fn: loadOperations })
        if (canAccess(role, 'admin')) {
          loaders.push({ label: 'config', fn: loadConfig })
          loaders.push({ label: 'users', fn: loadUsersList })
          loaders.push({ label: 'global billing', fn: loadAdminBilling })
        }
        const results = await Promise.allSettled(loaders.map((loader) => loader.fn()))
        elements.refreshAllButton.disabled = false
        const errors = []
        for (let index = 0; index < results.length; index += 1) {
          const result = results[index]
          if (result.status === 'rejected') {
            if (handleAuthError(result.reason)) return
            errors.push(loaders[index].label + ': ' + (result.reason?.message || String(result.reason)))
          }
        }
        renderStartupGuide()
        renderOverview()
        renderBilling()
        renderFiles()
        renderModelTest()
        renderRouteDebug()
        if (canAccess(role, 'operator')) renderOperations()
        if (canAccess(role, 'admin')) {
          await loadSelectedUserDetail()
          renderConfig()
          renderUsers()
        }
        if (errors.length > 0) {
          setAppFlash(errors.join(' | '), 'bad')
        }
      }

      async function saveConfig(path, content, button) {
        button.disabled = true
        try {
          const payload = await requestJson(path, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ content }),
          })
          if (payload?.preview) {
            state.config = state.config || {}
            state.config.preview = payload.preview
          }
          setFooterStatus(elements.configStatus, payload?.message || 'Saved.', payload?.restartRequired ? 'warn' : 'good')
          await loadConfig()
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.configStatus, error?.message || String(error), 'bad')
        } finally {
          button.disabled = false
        }
      }

      async function previewConfig() {
        elements.previewConfigButton.disabled = true
        try {
          const payload = await requestJson('/v1/config/preview', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ env: elements.envEditor.value, models: elements.modelsEditor.value, providers: elements.providersEditor.value }),
          })
          state.config = state.config || {}
          state.config.preview = payload?.files || null
          renderConfig()
          setFooterStatus(elements.configPreviewStatus, payload?.changed ? 'Preview shows pending changes.' : 'Preview matches current config.', payload?.changed ? 'warn' : 'good')
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.configPreviewStatus, error?.message || String(error), 'bad')
        } finally {
          elements.previewConfigButton.disabled = false
        }
      }

      async function rollbackConfig(historyId) {
        if (!historyId) return
        if (!window.confirm('Rollback to this configuration version? This will overwrite the current env, models, and providers files.')) return
        try {
          const payload = await requestJson('/v1/config/history/' + encodeURIComponent(historyId) + '/rollback', { method: 'POST' })
          setFooterStatus(elements.configStatus, payload?.message || 'Rollback complete.', 'good')
          await loadConfig()
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.configStatus, error?.message || String(error), 'bad')
        }
      }
      async function runAdminAction(button, body, successPrefix) {
        button.disabled = true
        try {
          const payload = await requestJson('/v1/admin/logs/migrate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
          const result = payload?.result || {}
          const detail = result.targetPath || result.sqlitePath || result.sourcePath || 'completed'
          setFooterStatus(elements.adminToolsStatus, successPrefix + ': ' + detail, 'good')
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.adminToolsStatus, error?.message || String(error), 'bad')
        } finally {
          button.disabled = false
        }
      }

      async function runPruneAction() {
        elements.pruneLogsButton.disabled = true
        try {
          const payload = await requestJson('/v1/admin/logs/prune', { method: 'POST' })
          const deletedRows = payload?.result?.deletedRows ?? 0
          setFooterStatus(elements.adminToolsStatus, 'Retention cleanup deleted ' + deletedRows + ' rows.', deletedRows > 0 ? 'good' : 'warn')
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.adminToolsStatus, error?.message || String(error), 'bad')
        } finally {
          elements.pruneLogsButton.disabled = false
        }
      }

      async function createMyKey(event) {
        event.preventDefault()
        elements.createMyKeyButton.disabled = true
        try {
          const payload = readKeyFormPayload('my-key')
          const result = await requestJson('/v1/me/keys', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          elements.myKeyForm.reset()
          elements.myKeySecretBox.classList.remove('hidden')
          elements.myKeySecret.textContent = result?.result?.apiKey || ''
          setFooterStatus(elements.myKeyStatus, 'API key created successfully.', 'good')
          await Promise.all([loadMyKeys(), loadMyBilling()])
        } catch (error) {
          if (handleAuthError(error)) return
          elements.myKeySecretBox.classList.add('hidden')
          setFooterStatus(elements.myKeyStatus, error?.message || String(error), 'bad')
        } finally {
          elements.createMyKeyButton.disabled = false
        }
      }

      async function handleMyKeyAction(action, keyId) {
        if (!keyId) return
        if (action === 'delete' && !window.confirm('Delete this API key permanently?')) return
        try {
          await requestJson('/v1/me/keys/' + encodeURIComponent(keyId) + (action === 'revoke' ? '/revoke' : ''), {
            method: action === 'revoke' ? 'POST' : 'DELETE',
          })
          setFooterStatus(elements.myKeyStatus, action === 'revoke' ? 'API key revoked.' : 'API key deleted.', action === 'revoke' ? 'warn' : 'good')
          await Promise.all([loadMyKeys(), loadMyBilling()])
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.myKeyStatus, error?.message || String(error), 'bad')
        }
      }

      async function uploadFile(event) {
        event.preventDefault()
        const file = elements.fileUploadInput.files?.[0]
        if (!file) {
          setFooterStatus(elements.fileUploadStatus, 'Choose a file first.', 'warn')
          return
        }
        elements.uploadFileButton.disabled = true
        try {
          const form = new FormData()
          form.append('purpose', elements.filePurpose.value || 'assistants')
          form.append('file', file, file.name)
          await requestJson('/v1/files', { method: 'POST', body: form })
          elements.fileUploadForm.reset()
          setFooterStatus(elements.fileUploadStatus, 'File uploaded successfully.', 'good')
          await loadFiles()
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.fileUploadStatus, error?.message || String(error), 'bad')
        } finally {
          elements.uploadFileButton.disabled = false
        }
      }

      async function handleFileAction(action, fileId) {
        if (!fileId) return
        if (action === 'download') {
          window.open('/v1/files/' + encodeURIComponent(fileId) + '/content', '_blank', 'noopener,noreferrer')
          return
        }
        if (action === 'delete' && !window.confirm('Delete this file permanently?')) return
        try {
          await requestJson('/v1/files/' + encodeURIComponent(fileId), { method: 'DELETE' })
          setFooterStatus(elements.fileUploadStatus, 'File deleted.', 'good')
          await loadFiles()
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.fileUploadStatus, error?.message || String(error), 'bad')
        }
      }

      async function transcribeAudio(event) {
        event.preventDefault()
        const file = elements.audioFileInput.files?.[0]
        if (!file) {
          setFooterStatus(elements.audioTranscriptionStatus, 'Choose an audio file first.', 'warn')
          return
        }
        elements.transcribeAudioButton.disabled = true
        try {
          const form = new FormData()
          form.append('model', elements.audioModel.value.trim() || 'whisper-1')
          form.append('response_format', elements.audioResponseFormat.value || 'json')
          if (elements.audioLanguage.value.trim()) form.append('language', elements.audioLanguage.value.trim())
          if (elements.audioPrompt.value.trim()) form.append('prompt', elements.audioPrompt.value.trim())
          form.append('file', file, file.name)

          const response = await fetch('/v1/audio/transcriptions', { method: 'POST', credentials: 'same-origin', body: form })
          const raw = await response.text()
          const contentType = response.headers.get('content-type') || ''
          if (!response.ok) {
            let payload = null
            try { payload = raw ? JSON.parse(raw) : null } catch {}
            throw createHttpError('/v1/audio/transcriptions', response, raw, payload)
          }
          if (contentType.includes('application/json')) {
            const payload = raw ? JSON.parse(raw) : {}
            elements.audioTranscriptionResult.textContent = typeof payload.text === 'string' ? payload.text : JSON.stringify(payload, null, 2)
          } else {
            elements.audioTranscriptionResult.textContent = raw || 'No transcription body returned.'
          }
          setFooterStatus(elements.audioTranscriptionStatus, 'Audio transcription completed.', 'good')
        } catch (error) {
          if (handleAuthError(error)) return
          elements.audioTranscriptionResult.textContent = 'Transcription failed.'
          setFooterStatus(elements.audioTranscriptionStatus, error?.message || String(error), 'bad')
        } finally {
          elements.transcribeAudioButton.disabled = false
        }
      }

      function moveTestValuesToRoute() {
        elements.routeModel.value = elements.testModel.value
        elements.routeSystem.value = elements.testSystem.value
        elements.routePrompt.value = elements.testInput.value
        if (elements.testEndpoint.value === 'embeddings') {
          document.querySelectorAll('[data-route-capability]').forEach((node) => {
            node.checked = node.value === 'embeddings'
          })
        }
        switchView('routes')
      }

      function moveRouteValuesToTest() {
        elements.testModel.value = elements.routeModel.value
        elements.testSystem.value = elements.routeSystem.value
        elements.testInput.value = elements.routePrompt.value
        if ((document.querySelector('[data-route-capability][value="embeddings"]') || {}).checked) {
          elements.testEndpoint.value = 'embeddings'
        }
        switchView('test')
      }

      async function runModelTest(event) {
        event.preventDefault()
        const model = elements.testModel.value
        const endpoint = elements.testEndpoint.value
        const input = elements.testInput.value.trim()
        if (!model || !input) {
          setFooterStatus(elements.modelTestStatus, 'Choose a model and enter a prompt first.', 'warn')
          return
        }
        elements.runModelTestButton.disabled = true
        try {
          const temperature = Number(elements.testTemperature.value)
          const maxTokens = Number(elements.testMaxTokens.value)
          let path = '/v1/chat/completions'
          let body = {}
          if (endpoint === 'chat') {
            const messages = []
            if (elements.testSystem.value.trim()) messages.push({ role: 'system', content: elements.testSystem.value.trim() })
            messages.push({ role: 'user', content: input })
            body = { model, messages, temperature, max_tokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.round(maxTokens) : undefined }
          } else if (endpoint === 'responses') {
            path = '/v1/responses'
            body = { model, input, instructions: elements.testSystem.value.trim() || undefined, temperature, max_output_tokens: Number.isFinite(maxTokens) && maxTokens > 0 ? Math.round(maxTokens) : undefined }
          } else {
            path = '/v1/embeddings'
            body = { model, input }
          }
          const result = await requestWithMeta(path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
          state.modelTest = {
            routeModel: result.headers['x-modelbank-route-model'] || result.payload?.model || model,
            routeProvider: result.headers['x-modelbank-route-provider'] || result.payload?.provider || '-',
            selectionMode: result.headers['x-modelbank-selection-mode'] || '-',
            meta: 'Endpoint ' + endpoint + ' | HTTP ' + result.status + ' | updated ' + new Date().toLocaleString(),
            badges: [{ label: endpoint, tone: 'good' }, { label: result.contentType.includes('json') ? 'json' : 'text', tone: 'warn' }],
            output: result.payload ? JSON.stringify(result.payload, null, 2) : (result.raw || 'No response body returned.'),
          }
          renderModelTest()
          setFooterStatus(elements.modelTestStatus, 'Model test completed successfully.', 'good')
        } catch (error) {
          if (handleAuthError(error)) return
          state.modelTest = {
            routeModel: '-',
            routeProvider: '-',
            selectionMode: '-',
            meta: 'Last run failed at ' + new Date().toLocaleString(),
            badges: [{ label: 'failed', tone: 'bad' }],
            output: error?.message || String(error),
          }
          renderModelTest()
          setFooterStatus(elements.modelTestStatus, error?.message || String(error), 'bad')
        } finally {
          elements.runModelTestButton.disabled = false
        }
      }

      async function runRouteDebug(event) {
        event.preventDefault()
        const model = elements.routeModel.value
        const prompt = elements.routePrompt.value.trim()
        if (!model || !prompt) {
          setFooterStatus(elements.routeDebugStatus, 'Choose a model and enter a prompt first.', 'warn')
          return
        }
        elements.runRouteDebugButton.disabled = true
        try {
          const requiredCapabilities = Array.from(document.querySelectorAll('[data-route-capability]:checked')).map((node) => node.value)
          const metadata = {}
          if (elements.routeCostPreference.value) metadata.modelbank_cost_preference = elements.routeCostPreference.value
          if (elements.routeEstimatedInput.value) metadata.modelbank_estimated_input_tokens = String(Math.round(Number(elements.routeEstimatedInput.value)))
          if (elements.routeEstimatedTotal.value) metadata.modelbank_estimated_total_tokens = String(Math.round(Number(elements.routeEstimatedTotal.value)))
          const messages = []
          if (elements.routeSystem.value.trim()) messages.push({ role: 'system', content: elements.routeSystem.value.trim() })
          messages.push({ role: 'user', content: prompt })
          state.routeDebug = await requestJson('/v1/route/preview', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model, stream: elements.routeStream.value === 'true', messages, requiredCapabilities, metadata }),
          })
          renderRouteDebug()
          setFooterStatus(elements.routeDebugStatus, 'Route preview generated.', 'good')
        } catch (error) {
          if (handleAuthError(error)) return
          state.routeDebug = null
          renderRouteDebug()
          setFooterStatus(elements.routeDebugStatus, error?.message || String(error), 'bad')
        } finally {
          elements.runRouteDebugButton.disabled = false
        }
      }

      async function submitLoginPasswordChange(event) {
        event.preventDefault()
        elements.loginPasswordSubmit.disabled = true
        try {
          const payload = readPasswordChangeForm('login-password', true)
          await requestJson('/v1/auth/change-password', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          elements.loginPasswordForm.reset()
          setFooterStatus(elements.loginPasswordStatus, 'Password updated. Sign in with the new password.', 'good')
          setFooterStatus(elements.loginError, '', '')
        } catch (error) {
          setFooterStatus(elements.loginPasswordStatus, error?.message || String(error), 'bad')
        } finally {
          elements.loginPasswordSubmit.disabled = false
        }
      }

      async function submitAccountPasswordChange(event) {
        event.preventDefault()
        elements.accountPasswordSubmit.disabled = true
        try {
          const payload = readPasswordChangeForm('account-password', false)
          await requestJson('/v1/me/password', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ currentPassword: payload.currentPassword, newPassword: payload.newPassword }),
          })
          elements.accountPasswordForm.reset()
          setFooterStatus(elements.accountPasswordStatus, 'Password updated for the current session user.', 'good')
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.accountPasswordStatus, error?.message || String(error), 'bad')
        } finally {
          elements.accountPasswordSubmit.disabled = false
        }
      }

      async function createUser(event) {
        event.preventDefault()
        elements.createUserButton.disabled = true
        try {
          const payload = {
            username: document.getElementById('create-user-username')?.value?.trim(),
            displayName: document.getElementById('create-user-display-name')?.value?.trim() || undefined,
            password: document.getElementById('create-user-password')?.value,
            role: document.getElementById('create-user-role')?.value,
            tenantId: document.getElementById('create-user-tenant')?.value?.trim() || undefined,
          }
          await requestJson('/v1/admin/users', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          elements.createUserForm.reset()
          setFooterStatus(elements.createUserStatus, 'User created successfully.', 'good')
          await loadUsersList()
          await loadSelectedUserDetail()
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.createUserStatus, error?.message || String(error), 'bad')
        } finally {
          elements.createUserButton.disabled = false
        }
      }

      async function saveSelectedUser(event) {
        event.preventDefault()
        if (!state.selectedUserId) return
        const statusNode = document.getElementById('user-detail-status')
        const button = document.getElementById('save-user-button')
        button.disabled = true
        try {
          const payload = {
            displayName: document.getElementById('selected-user-display-name')?.value?.trim() || undefined,
            tenantId: (() => {
              const value = document.getElementById('selected-user-tenant')?.value?.trim()
              return value ? value : null
            })(),
            role: document.getElementById('selected-user-role')?.value || undefined,
            disabled: Boolean(document.getElementById('selected-user-disabled')?.checked),
            password: document.getElementById('selected-user-password')?.value || undefined,
          }
          await requestJson('/v1/admin/users/' + encodeURIComponent(state.selectedUserId), {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          setFooterStatus(statusNode, 'User updated successfully.', 'good')
          await Promise.all([loadUsersList(), loadSelectedUserDetail()])
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(statusNode, error?.message || String(error), 'bad')
        } finally {
          button.disabled = false
        }
      }

      async function createAdminKey(event) {
        event.preventDefault()
        if (!state.selectedUserId) return
        const statusNode = document.getElementById('admin-key-status')
        const button = document.getElementById('create-admin-key-button')
        const secretBox = document.getElementById('admin-key-secret-box')
        const secretNode = document.getElementById('admin-key-secret')
        button.disabled = true
        try {
          const payload = readKeyFormPayload('admin-key')
          const result = await requestJson('/v1/admin/users/' + encodeURIComponent(state.selectedUserId) + '/keys', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          document.getElementById('admin-key-form')?.reset()
          secretBox.classList.remove('hidden')
          secretNode.textContent = result?.result?.apiKey || ''
          setFooterStatus(statusNode, 'Managed key created successfully.', 'good')
          await Promise.all([loadUsersList(), loadSelectedUserDetail(), loadAdminBilling()])
        } catch (error) {
          if (handleAuthError(error)) return
          secretBox.classList.add('hidden')
          setFooterStatus(statusNode, error?.message || String(error), 'bad')
        } finally {
          button.disabled = false
        }
      }

      async function handleAdminKeyAction(action, keyId) {
        if (!keyId) return
        const statusNode = document.getElementById('user-detail-status')
        if (action === 'delete' && !window.confirm('Delete this managed API key permanently?')) return
        try {
          await requestJson('/v1/admin/keys/' + encodeURIComponent(keyId) + (action === 'revoke' ? '/revoke' : ''), {
            method: action === 'revoke' ? 'POST' : 'DELETE',
          })
          setFooterStatus(statusNode, action === 'revoke' ? 'Managed key revoked.' : 'Managed key deleted.', action === 'revoke' ? 'warn' : 'good')
          await Promise.all([loadUsersList(), loadSelectedUserDetail(), loadAdminBilling()])
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(statusNode, error?.message || String(error), 'bad')
        }
      }

      elements.tabs.forEach((button) => {
        button.addEventListener('click', () => {
          const view = button.getAttribute('data-view')
          if (view) switchView(view)
        })
      })

      elements.loginForm.addEventListener('submit', () => {
        elements.loginSubmit.disabled = true
        setFooterStatus(elements.loginError, '', '')
      })
      elements.loginPasswordForm.addEventListener('submit', submitLoginPasswordChange)
      elements.languageToggleGlobal.addEventListener('click', toggleLanguage)
      elements.refreshAllButton.addEventListener('click', refreshAllData)
      elements.openHealthFromLogin.addEventListener('click', () => window.open('/health', '_blank', 'noopener,noreferrer'))
      elements.logoutButton.addEventListener('click', async () => {
        elements.logoutButton.disabled = true
        try {
          await fetch('/v1/auth/logout', { method: 'POST', credentials: 'same-origin' })
        } finally {
          window.location.href = '/dashboard'
        }
      })
      elements.operationsRangeSelect.addEventListener('change', async () => {
        if (!canAccess(state.principal?.role, 'operator')) return
        try {
          await loadOperations()
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.operationsStatus, error?.message || String(error), 'bad')
        }
      })
      elements.openHealthButton.addEventListener('click', () => window.open('/health', '_blank', 'noopener,noreferrer'))
      elements.accountPasswordForm.addEventListener('submit', submitAccountPasswordChange)
      elements.myKeyForm.addEventListener('submit', createMyKey)
      elements.fileUploadForm.addEventListener('submit', uploadFile)
      elements.reloadFilesButton.addEventListener('click', async () => {
        try {
          await loadFiles()
          setFooterStatus(elements.fileUploadStatus, 'Files reloaded.', 'good')
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.fileUploadStatus, error?.message || String(error), 'bad')
        }
      })
      elements.filesPurposeFilter.addEventListener('change', async () => {
        try {
          await loadFiles()
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.fileUploadStatus, error?.message || String(error), 'bad')
        }
      })
      elements.filesList.addEventListener('click', async (event) => {
        const target = event.target.closest('[data-file-action]')
        if (!target) return
        await handleFileAction(target.getAttribute('data-file-action'), target.getAttribute('data-file-id'))
      })
      elements.audioTranscriptionForm.addEventListener('submit', transcribeAudio)
      elements.modelTestForm.addEventListener('submit', runModelTest)
      elements.openRouteDebugFromTest.addEventListener('click', moveTestValuesToRoute)
      elements.routeDebugForm.addEventListener('submit', runRouteDebug)
      elements.copyRouteIntoTestButton.addEventListener('click', moveRouteValuesToTest)
      elements.myKeysList.addEventListener('click', async (event) => {
        const target = event.target.closest('[data-my-key-action]')
        if (!target) return
        await handleMyKeyAction(target.getAttribute('data-my-key-action'), target.getAttribute('data-key-id'))
      })
      elements.loadConfigButton.addEventListener('click', async () => {
        try {
          await loadConfig()
          setFooterStatus(elements.configStatus, 'Reloaded config from disk.', 'good')
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.configStatus, error?.message || String(error), 'bad')
        }
      })
      elements.previewConfigButton.addEventListener('click', previewConfig)
      elements.saveEnvButton.addEventListener('click', async () => { await saveConfig('/v1/config/env', elements.envEditor.value, elements.saveEnvButton) })
      elements.saveModelsButton.addEventListener('click', async () => { await saveConfig('/v1/config/models', elements.modelsEditor.value, elements.saveModelsButton) })
      elements.saveProvidersButton.addEventListener('click', async () => { await saveConfig('/v1/config/providers', elements.providersEditor.value, elements.saveProvidersButton) })
      elements.configHistoryList.addEventListener('click', async (event) => {
        const target = event.target.closest('[data-history-id]')
        if (!target) return
        try {
          await loadConfigHistoryDetail(target.getAttribute('data-history-id'))
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.configStatus, error?.message || String(error), 'bad')
        }
      })
      elements.configHistoryDetail.addEventListener('click', async (event) => {
        const target = event.target.closest('[data-history-action="rollback"]')
        if (!target) return
        await rollbackConfig(target.getAttribute('data-history-id'))
      })
      elements.migrateSqliteButton.addEventListener('click', async () => { await runAdminAction(elements.migrateSqliteButton, { action: 'jsonl-to-sqlite' }, 'Migrated logs into SQLite') })
      elements.exportMysqlButton.addEventListener('click', async () => { await runAdminAction(elements.exportMysqlButton, { action: 'sqlite-to-mysql-sql' }, 'Exported MySQL SQL dump') })
      elements.importMysqlButton.addEventListener('click', async () => { await runAdminAction(elements.importMysqlButton, { action: 'mysql-sql-to-sqlite' }, 'Imported MySQL SQL dump into SQLite') })
      elements.pruneLogsButton.addEventListener('click', async () => { await runPruneAction() })
      elements.createUserForm.addEventListener('submit', createUser)
      elements.usersList.addEventListener('click', async (event) => {
        const target = event.target.closest('[data-user-id]')
        if (!target) return
        state.selectedUserId = target.getAttribute('data-user-id')
        try {
          await loadSelectedUserDetail()
        } catch (error) {
          if (handleAuthError(error)) return
          setFooterStatus(elements.createUserStatus, error?.message || String(error), 'bad')
        }
      })
      elements.userDetail.addEventListener('submit', async (event) => {
        if (event.target.id === 'user-update-form') return saveSelectedUser(event)
        if (event.target.id === 'admin-key-form') return createAdminKey(event)
      })
      elements.userDetail.addEventListener('click', async (event) => {
        const target = event.target.closest('[data-admin-key-action]')
        if (!target) return
        await handleAdminKeyAction(target.getAttribute('data-admin-key-action'), target.getAttribute('data-key-id'))
      })

      async function bootDashboard() {
        updateSessionSummary()
        const principal = state.principal ?? await refreshAuth()
        elements.loginSubmit.disabled = false
        if (!principal) {
          await loadPublicStartupStatus()
          showLogin(initialLoginError || '')
          return
        }
        showApp()
        applyRoleLayout()
        await refreshAllData()
      }

      bootDashboard().catch((error) => {
        if (handleAuthError(error)) return
        showApp()
        applyRoleLayout()
        setAppFlash(error?.message || String(error), 'bad')
      })
    </script>
  </body>
</html>`
}
