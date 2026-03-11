export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>modelbank dashboard</title>
    <style>
      :root {
        color-scheme: light;
        --bg: #f4efe6;
        --panel: rgba(255, 250, 242, 0.88);
        --panel-strong: #fff7ea;
        --ink: #1f1d1a;
        --muted: #6e665a;
        --accent: #c75c2d;
        --accent-soft: rgba(199, 92, 45, 0.12);
        --line: rgba(64, 43, 24, 0.12);
        --good: #28745d;
        --bad: #a4392f;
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

      .shell {
        width: min(1200px, calc(100vw - 32px));
        margin: 0 auto;
        padding: 28px 0 40px;
      }

      .hero {
        display: grid;
        grid-template-columns: 1.4fr 0.9fr;
        gap: 20px;
        align-items: stretch;
      }

      .hero-card, .panel {
        background: var(--panel);
        backdrop-filter: blur(12px);
        border: 1px solid var(--line);
        border-radius: 24px;
        box-shadow: var(--shadow);
      }

      .hero-card {
        padding: 28px;
        position: relative;
        overflow: hidden;
      }

      .hero-card::after {
        content: "";
        position: absolute;
        inset: auto -40px -40px auto;
        width: 180px;
        height: 180px;
        background: radial-gradient(circle, rgba(199, 92, 45, 0.28), transparent 68%);
        pointer-events: none;
      }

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
        font-weight: 700;
        letter-spacing: -0.02em;
      }

      h1 {
        margin-top: 16px;
        font-size: clamp(34px, 4vw, 54px);
        line-height: 0.95;
      }

      .hero p {
        margin: 14px 0 0;
        color: var(--muted);
        font-size: 15px;
        line-height: 1.7;
      }

      .hero-stats {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 12px;
        margin-top: 24px;
      }

      .hero-stat {
        padding: 16px;
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.55);
        border: 1px solid rgba(64, 43, 24, 0.08);
      }

      .hero-stat .label {
        color: var(--muted);
        font-size: 12px;
        text-transform: uppercase;
        letter-spacing: 0.08em;
      }

      .hero-stat .value {
        margin-top: 8px;
        font-size: 28px;
        font-weight: 700;
      }

      .hero-actions {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        margin-top: 22px;
      }

      button, select {
        border: 1px solid transparent;
        font: inherit;
      }

      button {
        cursor: pointer;
        border-radius: 999px;
        padding: 12px 18px;
        background: var(--ink);
        color: #fff8f1;
        transition: transform 160ms ease, opacity 160ms ease, background 160ms ease;
      }

      button.secondary {
        background: transparent;
        color: var(--ink);
        border-color: var(--line);
      }

      button:hover { transform: translateY(-1px); }
      button:disabled { opacity: 0.6; cursor: wait; transform: none; }

      .status-card {
        padding: 22px;
        display: flex;
        flex-direction: column;
        gap: 16px;
      }

      .status-pill {
        display: inline-flex;
        width: fit-content;
        padding: 7px 12px;
        border-radius: 999px;
        font-size: 13px;
        font-weight: 700;
      }

      .status-pill.good {
        background: rgba(40, 116, 93, 0.14);
        color: var(--good);
      }

      .status-pill.bad {
        background: rgba(164, 57, 47, 0.14);
        color: var(--bad);
      }

      .status-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 12px;
      }

      .status-item {
        padding: 14px;
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.52);
        border: 1px solid rgba(64, 43, 24, 0.08);
        min-width: 0;
      }

      .controls {
        margin-top: 22px;
        display: flex;
        gap: 12px;
        flex-wrap: wrap;
        align-items: center;
      }

      .control {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 12px 14px;
        border-radius: 16px;
        background: var(--panel-strong);
        border: 1px solid var(--line);
      }

      .control label {
        color: var(--muted);
        font-size: 13px;
      }

      select {
        padding: 8px 12px;
        border-radius: 12px;
        background: #fffdf8;
        border-color: rgba(64, 43, 24, 0.12);
      }

      .grid {
        margin-top: 22px;
        display: grid;
        grid-template-columns: repeat(12, minmax(0, 1fr));
        gap: 18px;
      }

      .panel {
        padding: 22px;
      }

      .panel.span-4 { grid-column: span 4; }
      .panel.span-6 { grid-column: span 6; }
      .panel.span-8 { grid-column: span 8; }
      .panel.span-12 { grid-column: span 12; }

      .panel-header {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 12px;
        margin-bottom: 16px;
      }

      .panel-header p {
        margin: 0;
        color: var(--muted);
        font-size: 13px;
      }

      .metric-list, .entity-list {
        display: grid;
        gap: 12px;
      }

      .metric-row, .entity-row {
        display: flex;
        justify-content: space-between;
        gap: 14px;
        align-items: center;
        padding: 14px 0;
        border-bottom: 1px solid rgba(64, 43, 24, 0.08);
      }

      .metric-row:last-child, .entity-row:last-child { border-bottom: 0; }

      .name {
        font-weight: 700;
      }

      .config-path {
        display: block;
        margin-top: 4px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
      }

      .subtle {
        color: var(--muted);
        font-size: 13px;
      }

      .pill {
        padding: 6px 10px;
        border-radius: 999px;
        font-size: 12px;
        background: rgba(31, 29, 26, 0.06);
      }

      .bar {
        width: 100%;
        height: 10px;
        border-radius: 999px;
        background: rgba(31, 29, 26, 0.08);
        overflow: hidden;
        margin-top: 8px;
      }

      .bar > span {
        display: block;
        height: 100%;
        border-radius: inherit;
        background: linear-gradient(90deg, #ef9f6e, #c75c2d);
      }

      .chart {
        display: flex;
        align-items: end;
        gap: 10px;
        min-height: 220px;
        padding-top: 16px;
      }

      .chart-col {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
      }

      .chart-bar {
        width: 100%;
        max-width: 60px;
        min-height: 8px;
        border-radius: 18px 18px 8px 8px;
        background: linear-gradient(180deg, #d57b4a 0%, #8d3e21 100%);
      }

      .chart-label {
        font-size: 12px;
        color: var(--muted);
      }

      .muted-empty {
        padding: 18px 0;
        color: var(--muted);
      }

      .footer-note {
        margin-top: 20px;
        color: var(--muted);
        font-size: 13px;
      }

      .config-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 16px;
      }

      .editor-card {
        min-width: 0;
        padding: 18px;
        border-radius: 18px;
        background: rgba(255, 255, 255, 0.5);
        border: 1px solid rgba(64, 43, 24, 0.08);
      }

      .editor-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        margin-bottom: 10px;
      }

      .editor-actions {
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        margin-top: 14px;
      }

      .editor-path {
        display: block;
        margin-top: 6px;
        color: var(--muted);
        font-size: 12px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      textarea.config-editor {
        width: 100%;
        min-height: 280px;
        resize: vertical;
        border-radius: 16px;
        border: 1px solid rgba(64, 43, 24, 0.12);
        background: #fffdf8;
        color: var(--ink);
        padding: 14px;
        font: 13px/1.6 Consolas, "Cascadia Code", "SFMono-Regular", monospace;
      }

      .status-inline {
        min-height: 20px;
        color: var(--muted);
        font-size: 13px;
      }

      .status-inline.good {
        color: var(--good);
      }

      .status-inline.bad {
        color: var(--bad);
      }

      @media (max-width: 960px) {
        .hero { grid-template-columns: 1fr; }
        .panel.span-4, .panel.span-6, .panel.span-8, .panel.span-12 { grid-column: span 12; }
      }

      @media (prefers-reduced-motion: no-preference) {
        .hero-card, .status-card, .panel {
          animation: rise 500ms ease both;
        }
        .panel:nth-child(2) { animation-delay: 90ms; }
        .panel:nth-child(3) { animation-delay: 140ms; }
        .panel:nth-child(4) { animation-delay: 190ms; }
        .panel:nth-child(5) { animation-delay: 240ms; }
        @keyframes rise {
          from { opacity: 0; transform: translateY(18px); }
          to { opacity: 1; transform: translateY(0); }
        }
      }
    </style>
  </head>
  <body>
    <main class="shell">
      <section class="hero">
        <article class="hero-card">
          <span class="eyebrow">Modelbank Ops</span>
          <h1>See routing clearly,
            <br/>not just responses.</h1>
          <p>This dashboard reads the gateway health, provider health, and usage stats endpoints so we can spot traffic spikes, provider drift, and active tenants without digging through raw JSON.</p>
          <div class="hero-stats">
            <div class="hero-stat">
              <div class="label">Total Requests</div>
              <div class="value" id="hero-total">-</div>
            </div>
            <div class="hero-stat">
              <div class="label">Success Rate</div>
              <div class="value" id="hero-success">-</div>
            </div>
            <div class="hero-stat">
              <div class="label">Avg Latency</div>
              <div class="value" id="hero-latency">-</div>
            </div>
            <div class="hero-stat">
              <div class="label">Active Providers</div>
              <div class="value" id="hero-providers">-</div>
            </div>
          </div>
          <div class="hero-actions">
            <button id="refresh-button">Refresh Dashboard</button>
            <button class="secondary" id="open-health">Open Health JSON</button>
          </div>
        </article>
        <aside class="hero-card status-card">
          <div class="panel-header">
            <div>
              <h2>Gateway Status</h2>
              <p>Current service state and provider circuit health</p>
            </div>
            <span id="gateway-pill" class="status-pill">Loading</span>
          </div>
          <div class="status-grid">
            <div class="status-item">
              <div class="subtle">Service</div>
              <div class="name" id="service-name">-</div>
            </div>
            <div class="status-item">
              <div class="subtle">Providers Up</div>
              <div class="name" id="providers-up">-</div>
            </div>
            <div class="status-item">
              <div class="subtle">Models Config</div>
              <div class="name subtle config-path" id="models-path" title="-">-</div>
            </div>
            <div class="status-item">
              <div class="subtle">Providers Config</div>
              <div class="name subtle config-path" id="providers-path" title="-">-</div>
            </div>
            <div class="status-item">
              <div class="subtle">Log Store</div>
              <div class="name" id="log-store-kind">-</div>
            </div>
            <div class="status-item">
              <div class="subtle">Remote Access</div>
              <div class="name subtle config-path" id="access-url" title="-">-</div>
            </div>
          </div>
          <div class="footer-note" id="last-updated">Waiting for first refresh...</div>
        </aside>
      </section>

      <section class="controls">
        <div class="control">
          <label for="range-select">Time Range</label>
          <select id="range-select">
            <option value="1">Last 24h</option>
            <option value="7" selected>Last 7d</option>
            <option value="30">Last 30d</option>
          </select>
        </div>
      </section>

      <section class="grid">
        <article class="panel span-12">
          <div class="panel-header">
            <div>
              <h2>Configuration</h2>
              <p>Edit .env.local and models.json without leaving the dashboard. Model changes are validated before save and still require a restart to reload the registry.</p>
            </div>
            <button class="secondary" id="load-config-button">Reload Config</button>
          </div>
          <div class="config-grid">
            <section class="editor-card">
              <div class="editor-head">
                <div>
                  <div class="name">Environment</div>
                  <div class="subtle">Persisted to .env.local and applied to the current process.</div>
                </div>
                <div class="pill">No restart</div>
              </div>
              <span class="editor-path" id="env-config-path" title="-">-</span>
              <textarea class="config-editor" id="env-editor" spellcheck="false" placeholder="# OPENAI_API_KEY=..."></textarea>
              <div class="editor-actions">
                <button class="secondary" id="save-env-button">Save Env</button>
              </div>
            </section>
            <section class="editor-card">
              <div class="editor-head">
                <div>
                  <div class="name">Model Catalog</div>
                  <div class="subtle">Saved to models.json with registry validation before write.</div>
                </div>
                <div class="pill">Restart required</div>
              </div>
              <span class="editor-path" id="models-config-path" title="-">-</span>
              <textarea class="config-editor" id="models-editor" spellcheck="false" placeholder="{\n  &quot;models&quot;: []\n}"></textarea>
              <div class="editor-actions">
                <button class="secondary" id="save-models-button">Save Models</button>
              </div>
            </section>
          </div>
          <div class="footer-note status-inline" id="config-status">Config editor is ready.</div>
        </article>

        <article class="panel span-12">
          <div class="panel-header">
            <div>
              <h2>Admin Tools</h2>
              <p>Run log migrations, retention cleanup, and MySQL interchange tasks from the dashboard.</p>
            </div>
          </div>
          <div class="editor-actions">
            <button class="secondary" id="migrate-sqlite-button">Migrate JSONL to SQLite</button>
            <button class="secondary" id="export-mysql-button">Export SQLite to MySQL SQL</button>
            <button class="secondary" id="import-mysql-button">Import MySQL SQL to SQLite</button>
            <button class="secondary" id="prune-logs-button">Run Retention Cleanup</button>
          </div>
          <div class="footer-note status-inline" id="admin-status">Admin tools are ready.</div>
        </article>

        <article class="panel span-4">
          <div class="panel-header">
            <div>
              <h2>Provider Health</h2>
              <p>Latency, availability, and circuit state</p>
            </div>
          </div>
          <div class="entity-list" id="provider-health-list"></div>
        </article>

        <article class="panel span-8">
          <div class="panel-header">
            <div>
              <h2>Daily Traffic</h2>
              <p>Request volume by day across all models</p>
            </div>
          </div>
          <div class="chart" id="daily-chart"></div>
        </article>

        <article class="panel span-6">
          <div class="panel-header">
            <div>
              <h2>Models</h2>
              <p>Volume, success rate, and average latency</p>
            </div>
          </div>
          <div class="entity-list" id="models-list"></div>
        </article>

        <article class="panel span-6">
          <div class="panel-header">
            <div>
              <h2>Tenants</h2>
              <p>Who is using the gateway most heavily</p>
            </div>
          </div>
          <div class="entity-list" id="tenants-list"></div>
        </article>

        <article class="panel span-12">
          <div class="panel-header">
            <div>
              <h2>Endpoint Mix</h2>
              <p>Which API surfaces are carrying the most traffic</p>
            </div>
          </div>
          <div class="metric-list" id="endpoints-list"></div>
        </article>
      </section>
    </main>

    <script>
      const elements = {
        refreshButton: document.getElementById('refresh-button'),
        openHealth: document.getElementById('open-health'),
        loadConfigButton: document.getElementById('load-config-button'),
        saveEnvButton: document.getElementById('save-env-button'),
        saveModelsButton: document.getElementById('save-models-button'),
        migrateSqliteButton: document.getElementById('migrate-sqlite-button'),
        exportMysqlButton: document.getElementById('export-mysql-button'),
        importMysqlButton: document.getElementById('import-mysql-button'),
        pruneLogsButton: document.getElementById('prune-logs-button'),
        rangeSelect: document.getElementById('range-select'),
        gatewayPill: document.getElementById('gateway-pill'),
        serviceName: document.getElementById('service-name'),
        providersUp: document.getElementById('providers-up'),
        modelsPath: document.getElementById('models-path'),
        providersPath: document.getElementById('providers-path'),
        logStoreKind: document.getElementById('log-store-kind'),
        accessUrl: document.getElementById('access-url'),
        envConfigPath: document.getElementById('env-config-path'),
        modelsConfigPath: document.getElementById('models-config-path'),
        envEditor: document.getElementById('env-editor'),
        modelsEditor: document.getElementById('models-editor'),
        configStatus: document.getElementById('config-status'),
        adminStatus: document.getElementById('admin-status'),
        lastUpdated: document.getElementById('last-updated'),
        heroTotal: document.getElementById('hero-total'),
        heroSuccess: document.getElementById('hero-success'),
        heroLatency: document.getElementById('hero-latency'),
        heroProviders: document.getElementById('hero-providers'),
        providerHealthList: document.getElementById('provider-health-list'),
        dailyChart: document.getElementById('daily-chart'),
        modelsList: document.getElementById('models-list'),
        tenantsList: document.getElementById('tenants-list'),
        endpointsList: document.getElementById('endpoints-list'),
      }

      function formatPercent(value) {
        if (!Number.isFinite(value)) return '-'
        return value.toFixed(value >= 99 ? 0 : 1) + '%'
      }

      function formatMs(value) {
        if (!Number.isFinite(value)) return '-'
        return Math.round(value) + 'ms'
      }

      function formatDateLabel(value) {
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return value
        return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      }

      function emptyState(text) {
        return '<div class="muted-empty">' + text + '</div>'
      }

      function successRate(item) {
        const total = Number(item.totalRequests ?? 0)
        const success = Number(item.successfulRequests ?? 0)
        return total > 0 ? (success / total) * 100 : 0
      }

      function getFromDate(days) {
        const end = new Date()
        const start = new Date(end)
        start.setDate(start.getDate() - Number(days))
        return start.toISOString()
      }

      async function getJson(path) {
        const response = await fetch(path)
        if (!response.ok) {
          const body = await response.text()
          throw new Error(path + ' -> ' + response.status + ' ' + body)
        }
        return response.json()
      }

      function setConfigStatus(message, tone) {
        elements.configStatus.textContent = message
        elements.configStatus.className = 'footer-note status-inline' + (tone ? ' ' + tone : '')
      }

      function setAdminStatus(message, tone) {
        elements.adminStatus.textContent = message
        elements.adminStatus.className = 'footer-note status-inline' + (tone ? ' ' + tone : '')
      }

      async function saveConfig(path, button, content) {
        button.disabled = true
        try {
          const response = await fetch(path, {
            method: 'PUT',
            headers: {
              'content-type': 'application/json',
            },
            body: JSON.stringify({ content }),
          })
          const payload = await response.json()
          if (!response.ok) {
            throw new Error(payload?.error?.message ?? path + ' failed')
          }
          setConfigStatus(payload.message ?? 'Saved.', payload.restartRequired ? 'bad' : 'good')
          await refreshDashboard()
          return payload
        } finally {
          button.disabled = false
        }
      }

      async function runAdminAction(button, body, successPrefix) {
        button.disabled = true
        try {
          const response = await fetch('/v1/admin/logs/migrate', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
            },
            body: JSON.stringify(body),
          })
          const payload = await response.json()
          if (!response.ok) {
            throw new Error(payload?.error?.message ?? 'Admin action failed')
          }
          const result = payload?.result ?? {}
          const detail = result?.targetPath ?? result?.sqlitePath ?? result?.sourcePath ?? 'completed'
          setAdminStatus(successPrefix + ': ' + detail, 'good')
          await refreshDashboard()
          return payload
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          setAdminStatus(message, 'bad')
          throw error
        } finally {
          button.disabled = false
        }
      }

      async function runPruneAction() {
        elements.pruneLogsButton.disabled = true
        try {
          const response = await fetch('/v1/admin/logs/prune', {
            method: 'POST',
          })
          const payload = await response.json()
          if (!response.ok) {
            throw new Error(payload?.error?.message ?? 'Retention cleanup failed')
          }
          const deletedRows = payload?.result?.deletedRows ?? 0
          setAdminStatus('Retention cleanup deleted ' + deletedRows + ' rows.', deletedRows > 0 ? 'good' : '')
          await refreshDashboard()
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          setAdminStatus(message, 'bad')
          throw error
        } finally {
          elements.pruneLogsButton.disabled = false
        }
      }

      async function loadConfig() {
        elements.loadConfigButton.disabled = true
        try {
          const payload = await getJson('/v1/config')
          const envPath = payload?.paths?.envFile ?? '-'
          const modelsPath = payload?.paths?.modelsFile ?? '-'
          elements.envConfigPath.textContent = envPath
          elements.envConfigPath.title = envPath
          elements.modelsConfigPath.textContent = modelsPath
          elements.modelsConfigPath.title = modelsPath
          elements.envEditor.value = payload?.files?.env ?? ''
          elements.modelsEditor.value = payload?.files?.models ?? ''
          setConfigStatus('Loaded editable config files from disk.', 'good')
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          setConfigStatus(message, 'bad')
        } finally {
          elements.loadConfigButton.disabled = false
        }
      }

      function renderProviderHealth(items) {
        if (!items.length) {
          elements.providerHealthList.innerHTML = emptyState('No provider health data yet.')
          return
        }

        elements.providerHealthList.innerHTML = items.map((item) => {
          const badge = item.circuitState === 'open' ? 'open circuit' : item.ok ? 'healthy' : 'degraded'
          const fill = Math.max(6, Math.min(100, successRate(item) || (item.ok ? 100 : 12)))
          return \
            '<div class="entity-row">' +
              '<div style="flex:1">' +
                '<div class="name">' + item.provider + '</div>' +
                '<div class="subtle">' + badge + ' · ' + (item.detail ?? 'No detail') + '</div>' +
                '<div class="bar"><span style="width:' + fill + '%"></span></div>' +
              '</div>' +
              '<div style="text-align:right">' +
                '<div class="pill">' + (item.circuitState ?? 'closed') + '</div>' +
                '<div class="subtle" style="margin-top:8px">' + formatMs(item.latencyMs) + '</div>' +
              '</div>' +
            '</div>'
        }).join('')
      }

      function renderEntityList(target, items, nameKey, emptyText) {
        if (!items.length) {
          target.innerHTML = emptyState(emptyText)
          return
        }

        target.innerHTML = items.map((item) => {
          const total = Number(item.totalRequests ?? 0)
          const avgLatency = Number(item.averageDurationMs ?? 0)
          return \
            '<div class="entity-row">' +
              '<div style="flex:1">' +
                '<div class="name">' + item[nameKey] + '</div>' +
                '<div class="subtle">' + total + ' requests · ' + formatPercent(successRate(item)) + ' success</div>' +
                '<div class="bar"><span style="width:' + Math.max(8, Math.min(100, successRate(item))) + '%"></span></div>' +
              '</div>' +
              '<div style="text-align:right">' +
                '<div class="pill">' + formatMs(avgLatency) + '</div>' +
              '</div>' +
            '</div>'
        }).join('')
      }

      function renderEndpoints(items) {
        if (!items.length) {
          elements.endpointsList.innerHTML = emptyState('No endpoint stats yet.')
          return
        }

        const peak = Math.max(...items.map((item) => Number(item.totalRequests ?? 0)), 1)
        elements.endpointsList.innerHTML = items.map((item) => {
          const width = (Number(item.totalRequests ?? 0) / peak) * 100
          return \
            '<div class="metric-row">' +
              '<div style="flex:1">' +
                '<div class="name">' + item.endpoint + '</div>' +
                '<div class="subtle">' + formatPercent(successRate(item)) + ' success · ' + formatMs(Number(item.averageDurationMs ?? 0)) + '</div>' +
                '<div class="bar"><span style="width:' + Math.max(width, 8) + '%"></span></div>' +
              '</div>' +
              '<div class="pill">' + Number(item.totalRequests ?? 0) + '</div>' +
            '</div>'
        }).join('')
      }

      function renderDailyChart(items) {
        if (!items.length) {
          elements.dailyChart.innerHTML = emptyState('No daily traffic data yet.')
          return
        }

        const grouped = new Map()
        for (const item of items) {
          const key = item.date
          grouped.set(key, (grouped.get(key) ?? 0) + Number(item.totalRequests ?? 0))
        }
        const rows = [...grouped.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(-10)
        const peak = Math.max(...rows.map(([, value]) => value), 1)

        elements.dailyChart.innerHTML = rows.map(([date, value]) => {
          const height = Math.max(8, Math.round((value / peak) * 180))
          return \
            '<div class="chart-col">' +
              '<div class="subtle">' + value + '</div>' +
              '<div class="chart-bar" style="height:' + height + 'px"></div>' +
              '<div class="chart-label">' + formatDateLabel(date) + '</div>' +
            '</div>'
        }).join('')
      }

      function updateHero(modelItems, providerItems) {
        const total = modelItems.reduce((sum, item) => sum + Number(item.totalRequests ?? 0), 0)
        const ok = modelItems.reduce((sum, item) => sum + Number(item.successfulRequests ?? 0), 0)
        const weightedLatency = modelItems.reduce((sum, item) => sum + Number(item.averageDurationMs ?? 0) * Number(item.totalRequests ?? 0), 0)
        const avgLatency = total > 0 ? weightedLatency / total : 0
        const healthyProviders = providerItems.filter((item) => item.ok && item.circuitState !== 'open').length

        elements.heroTotal.textContent = String(total)
        elements.heroSuccess.textContent = formatPercent(total > 0 ? (ok / total) * 100 : 0)
        elements.heroLatency.textContent = formatMs(avgLatency)
        elements.heroProviders.textContent = String(healthyProviders)
      }

      async function refreshDashboard() {
        elements.refreshButton.disabled = true
        try {
          const days = elements.rangeSelect.value
          const from = encodeURIComponent(getFromDate(days))
          const [health, providerHealth, models, daily, tenants, endpoints] = await Promise.all([
            getJson('/health'),
            getJson('/v1/providers/health'),
            getJson('/v1/stats/models?from=' + from),
            getJson('/v1/stats/models/daily?from=' + from),
            getJson('/v1/stats/tenants?from=' + from),
            getJson('/v1/stats/endpoints?from=' + from),
          ])

          const providerItems = providerHealth.data ?? []
          const modelItems = models.data ?? []
          const tenantItems = tenants.data ?? []
          const endpointItems = endpoints.data ?? []
          const dailyItems = daily.data ?? []

          elements.gatewayPill.textContent = health.ok ? 'Gateway Healthy' : 'Gateway Degraded'
          elements.gatewayPill.className = 'status-pill ' + (health.ok ? 'good' : 'bad')
          elements.serviceName.textContent = health.service ?? 'modelbank-gateway'
          elements.providersUp.textContent = String(providerItems.filter((item) => item.ok).length)
          const modelsPath = health.modelsFile ?? '-'
          const providersPath = health.providersFile ?? '-'
          const logStoreKind = health?.requestLog?.kind ?? '-'
          const accessUrl = health?.deployment?.publicBaseUrl ?? health?.deployment?.access?.[0] ?? '-'
          elements.modelsPath.textContent = modelsPath
          elements.modelsPath.title = modelsPath
          elements.providersPath.textContent = providersPath
          elements.providersPath.title = providersPath
          elements.logStoreKind.textContent = logStoreKind
          elements.accessUrl.textContent = accessUrl
          elements.accessUrl.title = accessUrl
          elements.lastUpdated.textContent = 'Last updated ' + new Date().toLocaleString()

          updateHero(modelItems, providerItems)
          renderProviderHealth(providerItems)
          renderEntityList(elements.modelsList, modelItems, 'model', 'No model stats yet.')
          renderEntityList(elements.tenantsList, tenantItems, 'tenant', 'No tenant stats yet.')
          renderEndpoints(endpointItems)
          renderDailyChart(dailyItems)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          elements.gatewayPill.textContent = 'Load Failed'
          elements.gatewayPill.className = 'status-pill bad'
          elements.lastUpdated.textContent = message
          elements.providerHealthList.innerHTML = emptyState(message)
          elements.modelsList.innerHTML = emptyState(message)
          elements.tenantsList.innerHTML = emptyState(message)
          elements.endpointsList.innerHTML = emptyState(message)
          elements.dailyChart.innerHTML = emptyState(message)
        } finally {
          elements.refreshButton.disabled = false
        }
      }

      elements.refreshButton.addEventListener('click', refreshDashboard)
      elements.rangeSelect.addEventListener('change', refreshDashboard)
      elements.openHealth.addEventListener('click', () => window.open('/health', '_blank', 'noopener,noreferrer'))
      elements.loadConfigButton.addEventListener('click', loadConfig)
      elements.saveEnvButton.addEventListener('click', async () => {
        await saveConfig('/v1/config/env', elements.saveEnvButton, elements.envEditor.value)
      })
      elements.saveModelsButton.addEventListener('click', async () => {
        await saveConfig('/v1/config/models', elements.saveModelsButton, elements.modelsEditor.value)
      })
      elements.migrateSqliteButton.addEventListener('click', async () => {
        await runAdminAction(elements.migrateSqliteButton, { action: 'jsonl-to-sqlite' }, 'Migrated logs into SQLite')
      })
      elements.exportMysqlButton.addEventListener('click', async () => {
        await runAdminAction(elements.exportMysqlButton, { action: 'sqlite-to-mysql-sql' }, 'Exported MySQL SQL dump')
      })
      elements.importMysqlButton.addEventListener('click', async () => {
        await runAdminAction(elements.importMysqlButton, { action: 'mysql-sql-to-sqlite' }, 'Imported MySQL SQL dump into SQLite')
      })
      elements.pruneLogsButton.addEventListener('click', async () => {
        await runPruneAction()
      })

      async function bootDashboard() {
        await Promise.all([refreshDashboard(), loadConfig()])
      }

      bootDashboard()
    </script>
  </body>
</html>`
}






