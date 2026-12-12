/* Public accountability page: are roads actually being fixed? Aggregates only. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const t = (key, vars) => SadakI18n.t(key, vars);
  let stats = null;

  function tile(value, labelKey, kind) {
    const box = document.createElement('div');
    box.className = `stat${kind ? ` ${kind}` : ''}`;
    const number = document.createElement('span');
    number.className = 'value';
    number.textContent = value === null || value === undefined ? t('impact.na') : String(value);
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = t(labelKey);
    box.append(number, label);
    return box;
  }

  const pct = (value) => (value === null || value === undefined ? null : `${value}%`);
  const el = (tag, className, text) => { const node = document.createElement(tag); node.className = className; if (text !== undefined) node.textContent = text; return node; };

  function render() {
    if (!stats) return;
    $('impact-empty').hidden = stats.total > 0;
    $('impact-pct').textContent = pct(stats.citizenConfirmationPct) || t('impact.na');
    $('impact-resolved').textContent = t('impact.resolvedLine', { n: stats.resolved });
    $('impact-stats').replaceChildren(
      tile(stats.total, 'impact.total'),
      tile(stats.open, 'impact.open', 'pri'),
      tile(stats.resolved, 'impact.resolved'),
      tile(stats.overdue, 'impact.overdue', stats.overdue ? 'alert' : ''),
      tile(stats.medianDaysToFix === null || stats.medianDaysToFix === undefined ? null : `${stats.medianDaysToFix}d`, 'impact.median'),
      tile(stats.supportersTotal, 'impact.supporters'),
    );

    const total = Math.max(1, Object.values(stats.byCategory).reduce((sum, n) => sum + n, 0));
    $('impact-categories').replaceChildren(...Object.entries(stats.byCategory)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([category, count]) => {
        const share = Math.round((count / total) * 100);
        const head = el('div', 'bar-head');
        head.append(el('span', 'font-body text-body-md tx-on', t(`cat.${category}`)), el('span', 'font-mono text-mono-sm tx-pri tabular-nums', `${share}%`));
        const track = el('div', 'bar-track');
        const fill = el('div', 'bar-fill');
        fill.style.width = `${share}%`;
        track.appendChild(fill);
        const row = el('div', 'bar-row');
        row.append(head, track);
        return row;
      }));

    const order = ['Urgent', 'High', 'Normal', 'Low'];
    const tone = { Urgent: 'tx-tert', High: 'tx-pri', Normal: 'tx-on', Low: 'tx-var' };
    $('impact-sla').replaceChildren(...order.filter((severity) => stats.slaDays[severity] !== undefined).map((severity) => {
      const cell = el('div', 'sla-cell');
      cell.append(el('span', `font-label text-label-md ${tone[severity]}`, t(`sev.${severity}`)), el('span', 'font-mono text-mono-sm tx-on tabular-nums', `${stats.slaDays[severity]}d`));
      return cell;
    }));
  }

  // Loading, content, empty, error: one state at a time, set on <main> so CSS decides what is visible.
  function setState(state) {
    $('impact-main').dataset.state = state;
    $('impact-skel').hidden = state !== 'loading';
    $('impact-error').hidden = state !== 'error';
  }

  async function load() {
    setState('loading');
    try {
      const response = await fetch('/api/stats/public');
      if (!response.ok) throw new Error('bad response');
      stats = await response.json();
      render();
      setState(stats.total > 0 ? 'content' : 'empty');
    } catch (error) {
      setState('error');
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    window.addEventListener('sadak:language-change', render);
    $('impact-retry').addEventListener('click', load);
    load();
    let loadedAt = Date.now();
    window.addEventListener('sadak:route', (event) => { if (event.detail.tab === 'impact' && Date.now() - loadedAt > 60000) { loadedAt = Date.now(); load(); } });
  });
})();
