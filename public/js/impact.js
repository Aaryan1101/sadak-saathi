/* Public accountability page: are roads actually being fixed? Aggregates only. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const t = (key, vars) => SadakI18n.t(key, vars);
  let stats = null;

  function tile(value, labelKey, kind) {
    const box = document.createElement('div');
    box.className = `stat${kind ? ` ${kind}` : ''}`;
    const number = document.createElement('div');
    number.className = 'value';
    number.textContent = value === null || value === undefined ? t('impact.na') : String(value);
    const label = document.createElement('div');
    label.className = 'label';
    label.textContent = t(labelKey);
    box.append(number, label);
    return box;
  }

  const pct = (value) => (value === null || value === undefined ? null : `${value}%`);

  function render() {
    if (!stats) return;
    $('impact-empty').hidden = stats.total > 0;
    $('impact-stats').replaceChildren(
      tile(pct(stats.citizenConfirmationPct), 'impact.confirmed', 'hero'),
      tile(stats.total, 'impact.total'),
      tile(stats.resolved, 'impact.resolved', 'good'),
      tile(stats.open, 'impact.open'),
      tile(stats.overdue, 'impact.overdue', stats.overdue ? 'alert' : ''),
      tile(stats.openOver14Days, 'impact.over14', stats.openOver14Days ? 'alert' : ''),
      tile(stats.medianDaysToFix, 'impact.median'),
      tile(pct(stats.resolvedWithinTargetPct), 'impact.inTarget'),
      tile(stats.reopened, 'impact.reopened', stats.reopened ? 'alert' : ''),
      tile(stats.supportersTotal, 'impact.supporters'),
    );

    const max = Math.max(1, ...Object.values(stats.byCategory));
    $('impact-categories').replaceChildren(...Object.entries(stats.byCategory)
      .sort((a, b) => b[1] - a[1])
      .map(([category, count]) => {
        const row = document.createElement('div');
        row.className = 'bar';
        const name = document.createElement('span');
        name.textContent = t(`cat.${category}`);
        const track = document.createElement('div');
        track.className = 'track';
        const fill = document.createElement('div');
        fill.className = 'fill';
        fill.style.width = `${Math.round((count / max) * 100)}%`;
        track.appendChild(fill);
        const value = document.createElement('span');
        value.textContent = String(count);
        row.append(name, track, value);
        return row;
      }));

    $('impact-sla').replaceChildren(...Object.entries(stats.slaDays).map(([severity, days]) => {
      const chip = document.createElement('span');
      chip.className = `badge ${severity}`;
      chip.textContent = `${t(`sev.${severity}`)}: ${days}`;
      return chip;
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
