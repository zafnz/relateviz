// Phase 0 page wiring: native session, heartbeat, connection form, test
// buttons, graph view and configuration panel. Disposable.
'use strict';

(function () {
  const P = window.phase0;
  const $ = (id) => document.getElementById(id);
  const TOKEN_KEY = 'relateviz.session';

  // `static`: no native host. `native`: session established. `locked`: a
  // native host that refused the stored token.
  const state = { kind: 'static', session: null, token: null, config: null, configSource: 'none', graph: null };

  function show(value) {
    $('output').textContent = typeof value === 'string' ? value : P.stringify(value, 2);
  }

  function status(text) {
    $('status').textContent = text;
  }

  // -------------------------------------------------------------------------
  // Native session (N09). The token arrives once in the URL fragment, is kept
  // in localStorage (scoped to this exact origin, port included) and removed
  // from the address bar. Native endpoints get it in a request header.

  function takeToken() {
    const match = /(?:^#|&)token=([0-9a-f]+)/.exec(window.location.hash);
    if (match) {
      localStorage.setItem(TOKEN_KEY, match[1]);
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    return localStorage.getItem(TOKEN_KEY);
  }

  async function nativeFetch(path, options = {}) {
    return fetch(path, { ...options, headers: { ...(options.headers || {}), 'X-RelateViz-Session': state.token || '' } });
  }

  async function initSession() {
    state.token = takeToken();
    let response;
    try {
      response = await nativeFetch('relateviz/session');
    } catch (_) {
      return;
    }
    if (response.status === 401) {
      state.kind = 'locked';
      return;
    }
    if (response.ok && (response.headers.get('content-type') || '').includes('json')) {
      state.kind = 'native';
      state.session = await response.json();
    }
  }

  // -------------------------------------------------------------------------
  // Lifecycle (L03). One long-lived response per tab; if it ends, the tab
  // reconnects while the native process is still there.

  const tabId = Math.random().toString(36).slice(2);
  let heartbeatState = 'connecting';

  async function heartbeat() {
    let failures = 0;
    for (;;) {
      try {
        const response = await nativeFetch(`relateviz/heartbeat?tab=${tabId}`, { cache: 'no-store' });
        if (response.status === 401) { heartbeatState = 'refused'; renderStatus(); return; }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        failures = 0;
        heartbeatState = 'connected';
        renderStatus();
        const reader = response.body.getReader();
        while (!(await reader.read()).done) { /* each chunk is a keep-alive line */ }
        throw new Error('heartbeat ended');
      } catch (_) {
        failures += 1;
        heartbeatState = failures > 3 ? 'disconnected' : 'reconnecting';
        renderStatus();
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  }

  function renderStatus() {
    if (state.kind === 'static') return status('Static page: direct connection only; native features unavailable.');
    if (state.kind === 'locked') return status('Native host found, but this tab has no valid session. Open the URL printed by relateviz.');
    const s = state.session;
    const what = s.mode === 'embedded' ? `local store ${s.store}${s.readOnly ? ' (read-only)' : ''}`
      : s.mode === 'remote' ? `remote ${s.target}` : 'no database selected';
    const live = { connected: 'connected', connecting: 'connecting…', reconnecting: 'connection interrupted, retrying…',
      disconnected: 'DISCONNECTED: the native host has exited or is unreachable', refused: 'session refused' }[heartbeatState];
    status(`Native host: ${what}. Session ${live}.`);
    document.body.dataset.heartbeat = heartbeatState;
  }

  // -------------------------------------------------------------------------
  // Connection settings.

  function availableTransports() {
    return state.kind === 'native' && state.session.mode !== 'none' ? state.session.transports : ['http', 'bolt'];
  }

  function defaultUrl(transport) {
    if (state.kind === 'native' && state.session.mode !== 'none') {
      const { protocol, hostname, port } = window.location;
      const effectivePort = port || (protocol === 'https:' ? '443' : '80');
      return transport === 'bolt' ? `bolt://${hostname}:${effectivePort}` : window.location.origin;
    }
    const params = new URLSearchParams(window.location.search);
    return transport === 'bolt' ? params.get('bolt') || 'bolt://127.0.0.1:7687' : params.get('http') || 'http://127.0.0.1:7474';
  }

  function settings(transport = $('transport').value, overrides = {}) {
    const current = transport === $('transport').value;
    const proxied = state.kind === 'native' && state.session.mode !== 'none';
    return {
      url: current ? $('url').value : defaultUrl(transport),
      user: $('user').value,
      password: $('password').value,
      sessionToken: proxied ? state.token : undefined,
      ...overrides,
    };
  }

  const adapter = (transport = $('transport').value, overrides) => P.connect(transport, settings(transport, overrides));

  async function withAdapter(transport, fn) {
    const a = adapter(transport);
    try { return await fn(a); } finally { await a.close(); }
  }

  // -------------------------------------------------------------------------
  // Queries, suites and the graph.

  async function runQuery() {
    await withAdapter(undefined, async (a) => {
      try {
        const r = await a.run($('statement').value, JSON.parse($('parameters').value || '{}'));
        show({ fields: r.fields, rows: r.rows, counters: r.counters });
        state.graph.merge(P.extractGraph(r.rows));
      } catch (error) {
        show({ error: error.message, kind: error.kind, details: error.details });
      }
    });
  }

  async function expand(node) {
    await withAdapter(undefined, async (a) => {
      const r = await a.run('MATCH (n)-[r]-(m) WHERE elementId(n) = $id RETURN n, r, m', { id: node.id });
      state.graph.merge(P.extractGraph(r.rows));
      show({ expanded: node.id, rows: r.rows.length, view: state.graph.stats() });
    });
  }

  async function runSuite(name, transport = $('transport').value, ...args) {
    const suite = P.suites[name];
    const a = adapter(transport);
    try {
      const results = await suite(a, ...args);
      window.phase0Results = results;
      show(results);
      return results;
    } finally {
      await a.close();
    }
  }

  /** T03: the same statements through both transports. */
  async function compareTransports() {
    const results = await P.compareTransports(adapter('http'), adapter('bolt'));
    show(results);
    return results;
  }

  /** T04 needs extra adapters with altered settings. */
  async function runTransactions(transport = $('transport').value) {
    const made = [];
    const make = (overrides) => { const a = adapter(transport, overrides); made.push(a); return a; };
    try {
      return await runSuite('transactions', transport, make);
    } finally {
      await Promise.all(made.map((a) => a.close()));
    }
  }

  // -------------------------------------------------------------------------
  // Visualisation configuration (S01, S02). Native sidecar access when the
  // host offers it; file import/export always. Nothing is saved implicitly.

  function renderConfig() {
    const c = state.kind === 'native' && state.session.config;
    $('config-source').textContent = `Active configuration: ${state.configSource}` +
      (c ? ` · native file ${c.path} (${c.explicit ? 'selected with --ui-format' : 'beside the store'}, ${c.exists ? 'exists' : 'absent'})` : ' · no native file access');
    $('config-load').disabled = !c;
    $('config-save').disabled = !c;
    $('config-text').value = state.config ? JSON.stringify(state.config, null, 2) : '';
  }

  async function loadSidecar() {
    const r = await nativeFetch('relateviz/config');
    const body = await r.text();
    if (r.ok) {
      state.config = JSON.parse(body);
      state.configSource = 'sidecar';
    }
    renderConfig();
    const result = { status: r.status, body: r.ok ? state.config : JSON.parse(body) };
    show(result);
    return result;
  }

  async function saveSidecar(replaceMalformed = false) {
    const text = $('config-text').value;
    const r = await nativeFetch(`relateviz/config${replaceMalformed ? '?replaceMalformed=1' : ''}`, { method: 'PUT', body: text, headers: { 'Content-Type': 'application/json' } });
    const result = { status: r.status, body: await r.json() };
    if (r.ok) { state.config = JSON.parse(text); state.configSource = 'sidecar'; }
    renderConfig();
    show(result);
    return result;
  }

  async function importFile(file) {
    state.config = JSON.parse(await file.text());
    state.configSource = `imported file ${file.name} (in memory)`;
    renderConfig();
    return state.config;
  }

  function exportFile() {
    const blob = new Blob([JSON.stringify(state.config || {}, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'relateviz-styles.json';
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function editConfigInMemory() {
    state.config = JSON.parse($('config-text').value);
    if (!state.configSource.includes('in memory')) state.configSource += ' (changed in memory)';
    renderConfig();
  }

  // -------------------------------------------------------------------------

  async function init() {
    await initSession();
    const transports = availableTransports();
    $('transport').replaceChildren(...transports.map((t) => Object.assign(document.createElement('option'), { value: t, textContent: t === 'http' ? 'HTTP Query API' : 'Bolt (WebSocket)' })));
    $('url').value = defaultUrl($('transport').value);
    $('url').readOnly = state.kind === 'native' && state.session.mode !== 'none';
    if (state.kind === 'native' && state.session.credentials) {
      $('user').value = state.session.credentials.user;
      $('password').value = state.session.credentials.password;
    }
    $('transport').addEventListener('change', () => { $('url').value = defaultUrl($('transport').value); });
    $('run').addEventListener('click', runQuery);
    $('compare').addEventListener('click', compareTransports);
    for (const button of document.querySelectorAll('[data-suite]')) {
      button.addEventListener('click', () => (button.dataset.suite === 'transactions' ? runTransactions() : runSuite(button.dataset.suite)));
    }
    $('config-load').addEventListener('click', () => loadSidecar());
    $('config-save').addEventListener('click', () => saveSidecar());
    $('config-apply').addEventListener('click', editConfigInMemory);
    $('config-export').addEventListener('click', exportFile);
    $('config-import').addEventListener('change', (e) => e.target.files[0] && importFile(e.target.files[0]));
    state.graph = new P.GraphView($('graph'), { onExpand: expand });
    renderStatus();
    renderConfig();
    if (state.kind === 'native') heartbeat();
    P.app = { state, settings, adapter, runSuite, runTransactions, compareTransports, loadSidecar, saveSidecar, importFile, exportFile, runQuery, expand };
    document.body.dataset.ready = 'true';
  }

  init();
})();
