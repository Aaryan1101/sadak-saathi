/* Admin dashboard: work the queue by priority, keep the city accountable to its own targets. */
(function () {
  'use strict';

  const TOKEN_KEY = 'sadakSaathi:adminToken';
  const STATUSES = ['Pending', 'In review', 'In progress', 'Resolved', 'Rejected', 'Reopened'];
  const $ = (id) => document.getElementById(id);
  let municipalEnabled = false;
  let toastTimer = null;
  const photoUrls = new Map();

  function toast(message) {
    const node = $('toast');
    node.textContent = message;
    node.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { node.hidden = true; }, 3500);
  }

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    Object.entries(props).forEach(([key, value]) => {
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key in node) node[key] = value;
      else node.setAttribute(key, value);
    });
    node.append(...children.filter(Boolean));
    return node;
  }

  const HOT = new Set(['Urgent', 'High', 'Overdue', 'Reopened', 'Rejected']);
  const badge = (text, kind) => el('span', { class: `ad-chip${kind ? ` ${kind}` : ''}`, text });

  async function api(path, options = {}) {
    const token = sessionStorage.getItem(TOKEN_KEY);
    const response = await fetch(path, {
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}`, ...(options.headers || {}) },
    });
    if (response.status === 401) {
      showLogin();
      throw new Error('Please log in again.');
    }
    return response;
  }

  async function json(path, options) {
    const response = await api(path, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Request failed.');
    return data;
  }

  function showLogin() {
    sessionStorage.removeItem(TOKEN_KEY);
    $('login-card').hidden = false;
    $('dashboard').hidden = true;
    $('logout').hidden = true;
  }

  function showDashboard() {
    $('login-card').hidden = true;
    $('dashboard').hidden = false;
    $('logout').hidden = false;
  }

  const fmt = (value) => (value ? new Date(value).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');

  // ---- queue ------------------------------------------------------------------------

  function filters() {
    const params = new URLSearchParams({ sort: $('f-sort').value, limit: '300' });
    if ($('f-status').value) params.set('status', $('f-status').value);
    if ($('f-category').value) params.set('category', $('f-category').value);
    if ($('f-severity').value) params.set('severity', $('f-severity').value);
    if ($('f-overdue').checked) params.set('overdue', '1');
    if ($('f-q').value.trim()) params.set('q', $('f-q').value.trim());
    return params;
  }

  async function loadPhoto(id, image) {
    if (photoUrls.has(id)) { image.src = photoUrls.get(id); return; }
    try {
      const response = await api(`/api/admin/complaints/${id}/photo`);
      if (!response.ok) return;
      const url = URL.createObjectURL(await response.blob());
      photoUrls.set(id, url);
      image.src = url;
    } catch (error) { /* login prompt already shown */ }
  }

  function complaintCard(complaint) {
    const status = el('select', { class: 'ad-field-lg md:col-span-3', 'aria-label': `Update status for ${complaint.id}` },
      ...STATUSES.map((name) => el('option', { value: name, text: name, selected: name === complaint.status })));
    const note = el('input', { class: 'ad-field-lg md:col-span-4', type: 'text', maxLength: 500, value: complaint.adminNote || '', placeholder: 'Note shown to the citizen', 'aria-label': `Note for ${complaint.id}` });
    const department = el('input', { class: 'ad-field-lg md:col-span-3', type: 'text', maxLength: 80, value: complaint.department, 'aria-label': `Department for ${complaint.id}` });
    const message = el('span', { class: 'font-mono text-mono-sm tx-var', role: 'status' });
    const save = el('button', { class: 'ad-primary md:col-span-2', type: 'button', text: 'Save update' });

    save.addEventListener('click', async () => {
      save.disabled = true;
      message.textContent = 'Saving…';
      try {
        const data = await json(`/api/admin/complaints/${complaint.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: status.value, adminNote: note.value, department: department.value }),
        });
        card.replaceWith(complaintCard(data.complaint));
        toast(`Updated ${complaint.id}`);
      } catch (error) {
        message.textContent = error.message;
        message.className = 'ad-note err';
      } finally {
        save.disabled = false;
      }
    });

    const meta = el('header', { class: 'flex flex-wrap items-center justify-between gap-gutter-md' },
      el('div', { class: 'flex flex-wrap items-center gap-gutter-sm' },
        el('span', { class: 'font-mono text-mono-lg tx-pri tabular-nums', text: complaint.id }),
        badge(complaint.status, complaint.status === 'Resolved' ? 'done' : HOT.has(complaint.status) ? 'hot' : ''),
        badge(complaint.severity, HOT.has(complaint.severity) ? 'hot' : ''),
        badge(complaint.category, 'plain'),
        complaint.overdue ? badge('Overdue', 'hot') : null,
        complaint.supporters ? badge(`+${complaint.supporters} supporters`) : null,
        complaint.reopenCount ? badge(`Reopened ×${complaint.reopenCount}`, 'hot') : null,
        complaint.disputes && complaint.status === 'Resolved' ? badge(`${complaint.disputes} say not fixed`, 'hot') : null),
      el('span', { class: 'font-mono text-mono-sm tx-var tabular-nums', text: `Priority ${complaint.priority}` }),
    );

    const where = el('p', { class: 'font-body text-body-md tx-on' });
    where.append(el('span', { text: complaint.landmark || 'No landmark' }));
    if (complaint.mapUrl) {
      where.append(', ', el('a', { class: 'tx-pri', href: complaint.mapUrl, target: '_blank', rel: 'noopener', text: `Open map pin (${complaint.lat}, ${complaint.lng}${complaint.accuracy ? ` ±${complaint.accuracy} m` : ''})` }));
    }

    const body = el('div', { class: 'flex items-start justify-between gap-gutter-lg' },
      el('div', { class: 'flex flex-col gap-gutter-xs' }, el('h2', { class: 'font-headline text-title-lg tx-on', text: complaint.description }), where,
        el('p', { class: 'font-mono text-mono-sm tx-var tabular-nums', text: `Reported ${fmt(complaint.createdAt)}, target ${fmt(complaint.dueBy)}, ${complaint.language}, ${complaint.inputMode}${complaint.provider ? `/${complaint.provider}` : ''}${complaint.contactPhone ? `, ☎ ${complaint.contactPhone}${complaint.contactName ? ` (${complaint.contactName})` : ''}` : ''}` })),
    );
    if (complaint.hasPhoto) {
      const image = el('img', { class: 'w-24 h-24 rounded-lg object-cover cursor-pointer shrink-0', alt: `Photo for ${complaint.id}` });
      image.addEventListener('click', () => { if (image.src) window.open(image.src, '_blank', 'noopener'); });
      loadPhoto(complaint.id, image);
      body.append(image);
    }

    const sync = complaint.municipal || {};
    const actions = el('div', { class: 'flex flex-wrap items-center gap-gutter-md' }, message);
    const syncLine = el('span', { class: 'font-mono text-mono-sm tx-var' });
    if (municipalEnabled) {
      syncLine.textContent = `City system: ${sync.sync || 'pending'}${sync.reference ? `, ref ${sync.reference}` : ''}${sync.lastError ? `, ${sync.lastError}` : ''}`;
      actions.append(syncLine);
      if (sync.sync !== 'synced') {
        const resync = el('button', { class: 'ad-pill', type: 'button', text: 'Resend to city' });
        resync.addEventListener('click', async () => {
          resync.disabled = true;
          try {
            const data = await json(`/api/admin/complaints/${complaint.id}/resync`, { method: 'POST' });
            card.replaceWith(complaintCard(data.complaint));
          } catch (error) { toast(error.message); resync.disabled = false; }
        });
        actions.append(resync);
      }
    }

    const card = el('article', { class: 'ad-card' },
      meta, body,
      el('footer', { class: 'ad-foot' }, status, department, note, save),
      actions,
    );
    return card;
  }

  async function loadList() {
    $('list-message').textContent = 'Loading…';
    try {
      const data = await json(`/api/admin/complaints?${filters()}`);
      $('list-message').textContent = `${data.complaints.length} of ${data.total} shown`;
      $('list').replaceChildren(...data.complaints.map(complaintCard));
      if (!data.complaints.length) $('list').append(el('p', { class: 'ad-note', text: 'No complaints match these filters.' }));
    } catch (error) {
      $('list-message').textContent = error.message;
    }
  }

  // ---- insights ---------------------------------------------------------------------

  function stat(value, label, kind) {
    return el('div', { class: `stat glass-card border rounded-xl p-gutter-lg${kind ? ` ${kind}` : ''}` },
      el('div', { class: 'value', text: value === null || value === undefined ? '—' : String(value) }),
      el('div', { class: 'label', text: label }));
  }

  function bars(container, counts) {
    const max = Math.max(1, ...Object.values(counts));
    container.replaceChildren(...Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([name, count]) => {
      const fill = el('div', { class: 'ad-fill' });
      fill.style.width = `${Math.round((count / max) * 100)}%`;
      return el('div', { class: 'ad-bar-row' }, el('span', { text: name }), el('div', { class: 'ad-track' }, fill), el('span', { text: String(count) }));
    }));
    if (!Object.keys(counts).length) container.append(el('p', { class: 'tx-var', text: 'No data yet.' }));
  }

  const pct = (value) => (value === null || value === undefined ? '—' : `${value}%`);

  async function loadInsights() {
    const m = await json('/api/admin/metrics');
    municipalEnabled = m.municipal.enabled;
    const r = m.repair;
    $('m-stats').replaceChildren(
      stat(r.open, 'Open complaints'),
      stat(r.overdue, 'Past target date', r.overdue ? 'alert' : 'good'),
      stat(r.openOver14Days, 'Open over 14 days', r.openOver14Days ? 'alert' : ''),
      stat(r.medianDaysToFix, 'Median days to fix'),
      stat(pct(r.resolvedWithinTargetPct), 'Fixed within target'),
      stat(pct(r.citizenConfirmationPct), 'Citizens confirm fixed', 'good'),
      stat(r.citizenSaysNotFixed, 'Say “not fixed”', r.citizenSaysNotFixed ? 'alert' : ''),
      stat(r.reopened, 'Reopened complaints', r.reopened ? 'alert' : ''),
      stat(pct(m.funnel.overall.completionPct), 'Voice completion'),
      stat(m.funnel.overall.medianSecondsToFile === null ? null : `${m.funnel.overall.medianSecondsToFile}s`, 'Median time to file'),
    );

    const table = $('m-funnel');
    const header = el('tr', {}, ...['Language / engine', 'Started', 'Heard', 'Confirm', 'Filed', 'Completion', 'Typed instead', 'Asked follow-up', 'Median time'].map((text) => el('th', { text })));
    const row = (name, f) => el('tr', {}, ...[name, f.started, f.transcribed, f.reachedConfirm, f.filed, pct(f.completionPct), pct(f.typedFallbackPct), pct(f.followUpPct), f.medianSecondsToFile === null ? '—' : `${f.medianSecondsToFile}s`].map((text) => el('td', { text: String(text) })));
    table.replaceChildren(
      header,
      row('All', m.funnel.overall),
      ...Object.entries(m.funnel.byLanguage).map(([lang, f]) => row(lang, f)),
      ...Object.entries(m.funnel.byProvider).map(([provider, f]) => row(`engine: ${provider}`, f)),
    );

    bars($('m-dept'), m.byDepartment);
    bars($('m-cat'), m.byCategory);
    const sync = m.municipal;
    $('m-municipal').textContent = sync.enabled
      ? `Webhook connected. Synced: ${sync.synced || 0}, retrying: ${sync.pending || 0}, failed: ${sync.failed || 0}.`
      : 'No MUNICIPAL_WEBHOOK_URL is set. Complaints are held in this desk only; export the CSV for the ward office, or connect the city system with the webhook (see README).';
    $('default-password').hidden = !m.defaultPassword;
  }

  async function exportCsv() {
    try {
      const response = await api('/api/admin/export.csv');
      const url = URL.createObjectURL(await response.blob());
      const link = el('a', { href: url, download: `sadak-saathi-${new Date().toISOString().slice(0, 10)}.csv` });
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error) { toast(error.message); }
  }

  let adminMap = null;

  async function loadMap() {
    const [list, spots] = await Promise.all([
      json('/api/admin/complaints?status=open&limit=500'),
      json('/api/admin/hotspots'),
    ]);
    if (adminMap) { adminMap.remove(); adminMap = null; }
    adminMap = await SadakMap.overview($('admin-map'), list.complaints, spots.hotspots, null);
  }

  function fillTable(table, head, rows, empty) {
    if (!rows.length) { table.replaceChildren(el('tbody', {}, el('tr', {}, el('td', { text: empty })))); return; }
    table.replaceChildren(
      el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { text: h })))),
      el('tbody', {}, ...rows.map((row) => el('tr', {}, ...row.map((cell) => el('td', { text: String(cell) }))))),
    );
  }

  async function loadSafety() {
    const [alerts, rough] = await Promise.all([json('/api/admin/alerts'), json('/api/admin/road-roughness')]);
    const relay = $('safety-relay');
    relay.className = 'ad-note';
    relay.textContent = alerts.dispatchConfigured
      ? 'Alert relay is configured: contacts are messaged automatically.'
      : 'No alert relay configured (ALERT_WEBHOOK_URL). Riders get a one-tap SMS on their own phone instead. Set the relay before a public launch.';
    fillTable($('safety-alerts'), ['When', 'Type', 'Status', 'Contacts', 'Delivery', 'Where'],
      alerts.alerts.map((a) => [new Date(a.createdAt).toLocaleString(), a.kind, a.outcome || a.status, a.contacts, a.dispatch || '—', `${a.lat.toFixed(4)}, ${a.lng.toFixed(4)}`]), 'No alerts yet.');
    fillTable($('safety-rough'), ['Riders', 'Roughness', 'Last reported', 'Where'],
      (rough.spots || []).map((s) => [s.people, s.strength, new Date(s.lastAt).toLocaleString(), `${Number(s.lat).toFixed(4)}, ${Number(s.lng).toFixed(4)}`]), 'No rough road reported yet.');
  }

  function selectTab(name) {
    const tabs = { queue: 'panel-queue', insights: 'panel-insights', map: 'panel-map', safety: 'panel-safety' };
    Object.entries(tabs).forEach(([key, panel]) => {
      $(`tab-${key}`).setAttribute('aria-selected', String(key === name));
      $(panel).hidden = key !== name;
    });
    if (name === 'insights') loadInsights().catch((error) => toast(error.message));
    if (name === 'safety') loadSafety().catch((error) => toast(error.message));
    if (name === 'map') loadMap().catch((error) => toast(error.message));
  }

  async function enter() {
    showDashboard();
    // Metrics tell us whether the city webhook is on (for the resend buttons) before cards render.
    await loadInsights().catch(() => {});
    await loadList();
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('login-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const message = $('login-message');
      message.hidden = true;
      try {
        const response = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('password').value }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Login failed.');
        sessionStorage.setItem(TOKEN_KEY, data.token);
        $('password').value = '';
        $('default-password').hidden = !data.defaultPassword;
        await enter();
      } catch (error) {
        message.textContent = error.message;
        message.hidden = false;
      }
    });
    $('logout').addEventListener('click', () => { showLogin(); $('list').replaceChildren(); });
    $('tab-queue').addEventListener('click', () => selectTab('queue'));
    $('tab-insights').addEventListener('click', () => selectTab('insights'));
    $('tab-map').addEventListener('click', () => selectTab('map'));
    $('tab-safety').addEventListener('click', () => selectTab('safety'));
    ['f-status', 'f-category', 'f-severity', 'f-sort', 'f-overdue'].forEach((id) => $(id).addEventListener('change', loadList));
    let timer = null;
    $('f-q').addEventListener('input', () => { window.clearTimeout(timer); timer = window.setTimeout(loadList, 300); });
    $('export').addEventListener('click', exportCsv);

    if (sessionStorage.getItem(TOKEN_KEY)) enter().catch(showLogin);
  });
})();
