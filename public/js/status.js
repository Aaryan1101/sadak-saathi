/* Status lookup by voice or text, plus the citizen checks that keep "resolved" honest. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const t = (key, vars) => SadakI18n.t(key, vars);
  let listening = null;
  let current = null;
  let toastTimer = null;

  function toast(message) {
    const node = $('toast');
    node.textContent = message;
    node.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { node.hidden = true; }, 3500);
  }

  function say(message, kind) {
    const node = $('status-message');
    node.hidden = !message;
    node.textContent = message || '';
    node.className = `notice${kind ? ` ${kind}` : ''}`;
  }

  function fmt(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? ''
      : date.toLocaleString(SadakVoice.getLanguage(), { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function fmtShort(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
    if (date.toDateString() === new Date().toDateString()) return `${t('status.today')}, ${time}`;
    return `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`;
  }

  function fmtDay(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(SadakVoice.getLanguage(), { day: 'numeric', month: 'short', year: 'numeric' });
  }

  const badgeClass = (status) => status.replace(/\s+/g, '-');

  function headline(complaint) {
    const note = complaint.adminNote ? t('status.noteSpoken', { note: complaint.adminNote }) : '';
    return t('status.spoken', {
      digits: SadakI18n.spokenId(complaint.id),
      category: t(`cat.${complaint.category}`),
      status: t(`status.${complaint.status}`),
      note,
    });
  }

  const STEPS = ['Pending', 'In review', 'In progress', 'Resolved'];

  /** Where a complaint is on its way to being fixed, as a rail of four stops. */
  function fillRail(list, status) {
    const at = status === 'Reopened' ? 0 : STEPS.indexOf(status);
    list.replaceChildren(...STEPS.map((step, index) => {
      const stop = document.createElement('li');
      stop.className = `stop${index < at ? ' done' : ''}${index === at ? ' now' : ''}`;
      const dot = document.createElement('span');
      dot.className = 'dot';
      const name = document.createElement('span');
      name.className = 'stop-name';
      name.textContent = t(`status.${step}`);
      stop.append(dot, name);
      return stop;
    }));
    list.classList.toggle('stopped', status === 'Rejected');
  }

  function render(complaint, speakIt) {
    current = complaint;
    const open = ['Pending', 'In review', 'In progress', 'Reopened'].includes(complaint.status);
    $('result').hidden = false;
    $('r-id').textContent = complaint.id;
    $('r-title').textContent = complaint.description || `${t(`cat.${complaint.category}`)}${complaint.landmark ? `, ${complaint.landmark}` : ''}`;
    const badge = $('r-status');
    badge.textContent = t(`status.${complaint.status}`);
    badge.className = `badge ${badgeClass(complaint.status)}`;
    fillRail($('r-rail'), complaint.status);
    $('r-headline').textContent = headline(complaint);
    $('r-created').textContent = fmt(complaint.createdAt);
    $('r-updated').textContent = fmt(complaint.updatedAt);
    $('r-due-box').hidden = !open;
    $('r-due').textContent = fmtDay(complaint.dueBy);
    $('r-overdue').hidden = !(open && complaint.overdue);
    $('r-dept').textContent = complaint.department;
    $('r-ref-box').hidden = !complaint.reference;
    $('r-ref').textContent = complaint.reference || '';
    $('r-note').textContent = complaint.adminNote || t('status.noNote');
    $('r-supporters').hidden = !complaint.supporters;
    $('r-supporters').textContent = t('status.supporters', { n: complaint.supporters });
    $('support-button').hidden = !open;
    $('support-label').textContent = t('status.meToo', { n: complaint.supporters || 0 });
    $('verify-box').hidden = complaint.status !== 'Resolved';
    const { confirmedFixed, notFixed } = complaint.verification;
    $('verify-yes-label').textContent = t('verify.yesN', { n: confirmedFixed || 0 });
    $('verify-no-label').textContent = t('verify.noN', { n: notFixed || 0 });
    $('verify-counts').textContent = [
      confirmedFixed ? t('verify.confirmed', { yes: confirmedFixed }) : '',
      notFixed ? t('verify.disputed', { no: notFixed }) : '',
    ].filter(Boolean).join(', ');
    const entries = complaint.history.slice().reverse();
    $('r-history').replaceChildren(...entries.map((entry, index) => {
      const li = document.createElement('li');
      li.className = 'flex items-start justify-between gap-gutter-md';
      const left = document.createElement('div');
      left.className = 'flex items-center gap-gutter-sm min-w-0';
      const dot = document.createElement('span');
      dot.className = `w-2 h-2 rounded-full shrink-0 ${index === 0 ? 'bg-light-primary dark:bg-dark-primary' : 'bg-light-outline dark:bg-dark-outline'}`;
      const text = document.createElement('span');
      text.className = `font-body text-body-md ${index === 0 ? 'tx-on' : 'tx-var'}`;
      text.textContent = entry.note ? `${t(`status.${entry.status}`)} · ${entry.note}` : t(`status.${entry.status}`);
      left.append(dot, text);
      const when = document.createElement('span');
      when.className = 'font-mono text-mono-sm tx-var tabular-nums shrink-0';
      when.textContent = fmtShort(entry.at);
      li.append(left, when);
      return li;
    }));
    const days = complaint.dueBy ? Math.max(1, Math.floor((Date.now() - Date.parse(complaint.dueBy)) / 86400000)) : 1;
    $('r-overdue-sub').textContent = t('status.targetWas', { date: fmtDay(complaint.dueBy) });
    $('r-overdue-days').textContent = t('status.overdueDays', { n: days });
    SadakMine.patch(complaint.id, { status: complaint.status, category: complaint.category });
    renderMine();
    if (speakIt) SadakVoice.speak(headline(complaint));
  }

  async function lookup(text, viaVoice, quiet = false) {
    const ref = SadakSpoken.extractComplaintRef(text);
    if (!ref) {
      $('result').hidden = true;
      say(t('status.noNumber'), 'warn');
      SadakVoice.speak(t('status.noNumber'));
      return;
    }
    say(t('status.checking'));
    if (!quiet) { $('result').hidden = true; $('result-skel').hidden = false; }
    if (ref.id) $('ref-input').value = ref.id;
    SadakTrack.event(viaVoice ? 'status_voice' : 'status_lookup');
    try {
      const response = await fetch(`/api/complaints/${encodeURIComponent(ref.id || ref.serial)}`);
      const data = await response.json().catch(() => ({}));
      if (response.status === 404) throw new Error(t('status.notFound'));
      if (!response.ok) throw new Error(data.error || t('err.generic'));
      say('');
      $('ref-input').value = data.id;
      $('result-skel').hidden = true;
      render(data, !quiet);
    } catch (error) {
      $('result-skel').hidden = true;
      $('result').hidden = true;
      const message = error instanceof TypeError ? t('err.network') : error.message;
      say(message, 'err');
      SadakVoice.speak(message);
    }
  }

  function startVoice() {
    if (listening) { listening.stop(); return; }
    if (!SadakVoice.supported) { say(t('say.unsupported'), 'warn'); $('ref-input').focus(); return; }
    const mic = $('status-mic');
    mic.classList.add('is-listening');
    mic.setAttribute('aria-pressed', 'true');
    $('status-heard').hidden = false;
    $('status-heard').textContent = t('status.listening');
    const finish = () => { listening = null; mic.classList.remove('is-listening'); mic.setAttribute('aria-pressed', 'false'); };
    try {
      listening = SadakVoice.startRecognition({
        onStatus(text) { $('status-heard').textContent = text; },
        onText(text) { $('status-heard').textContent = text; },
        onEnd(text) {
          finish();
          if (text) lookup(text, true);
          else { $('status-heard').hidden = true; say(t('say.noSpeech'), 'warn'); }
        },
        onError(error) {
          finish();
          $('status-heard').hidden = true;
          const kind = SadakVoice.errorKind(error);
          say(t(kind === 'denied' ? 'say.denied' : kind === 'network' ? 'say.network' : 'say.error'), 'warn');
        },
      });
    } catch (error) {
      finish();
      say(t('say.unsupported'), 'warn');
    }
  }

  async function post(path, body) {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || t('err.generic'));
    return data;
  }

  async function support() {
    $('support-button').disabled = true;
    try {
      const data = await post(`/api/complaints/${encodeURIComponent(current.id)}/support`, { deviceId: SadakTrack.deviceId() });
      render(data, false);
      toast(t('status.supported'));
    } catch (error) {
      toast(error.message);
    } finally {
      $('support-button').disabled = false;
    }
  }

  async function verify(fixed) {
    const mine = SadakMine.get(current.id);
    try {
      const data = await post(`/api/complaints/${encodeURIComponent(current.id)}/verify`, { fixed, token: mine && mine.token });
      render(data, false);
      const message = fixed ? t('verify.thanksYes') : data.status === 'Reopened' ? t('verify.reopened') : t('verify.thanksNo');
      toast(message);
      SadakVoice.speak(message);
    } catch (error) {
      toast(error.message);
    }
  }

  function renderMine() {
    const list = SadakMine.list();
    const failed = $('mine-empty').dataset.failed === '1' && window.SadakAccount && SadakAccount.signedIn();
    $('mine-empty').hidden = list.length > 0 && !failed;
    $('mine-empty').textContent = failed ? t('status.mineFail') : t('status.mineEmpty');
    $('mine-list').replaceChildren(...list.map((item) => {
      const li = document.createElement('li');
      li.className = 'mine-card';
      const text = document.createElement('div');
      text.className = 'flex flex-col gap-gutter-xs min-w-0';
      const id = document.createElement('span');
      id.className = 'id';
      id.textContent = item.id;
      const title = document.createElement('span');
      title.className = 'font-title text-title-md tx-on';
      title.textContent = t(`cat.${item.category}`);
      const meta = document.createElement('span');
      meta.className = 'font-body text-body-md tx-var';
      meta.textContent = t(`status.${item.status || 'Pending'}`);
      text.append(id, title, meta);
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn-quiet';
      open.textContent = t('status.check');
      open.addEventListener('click', () => { $('ref-input').value = item.id; lookup(item.id, false); $('panel-status').scrollTop = 0; });
      li.append(text, open);
      return li;
    }));
  }

  // Signed in: the list comes from the server, so it follows the person to any phone.
  async function syncAccount() {
    if (!window.SadakAccount || !SadakAccount.signedIn()) { renderMine(); return false; }
    const mine = await SadakAccount.complaints();
    $('mine-empty').dataset.failed = mine ? '' : '1';
    if (!mine) { renderMine(); return false; }
    mine.forEach((item) => {
      const known = SadakMine.get(item.id);
      if (known) SadakMine.patch(item.id, { status: item.status, category: item.category });
      else SadakMine.add({ id: item.id, category: item.category, status: item.status, createdAt: item.createdAt, claimed: true });
    });
    renderMine();
    return true;
  }

  async function refreshAll() {
    await syncAccount();
    await Promise.all(SadakMine.list().map(async (item) => {
      try {
        const response = await fetch(`/api/complaints/${encodeURIComponent(item.id)}`);
        if (response.ok) {
          const data = await response.json();
          SadakMine.patch(item.id, { status: data.status });
        }
      } catch (error) { /* offline: keep cached status */ }
    }));
    renderMine();
  }

  document.addEventListener('DOMContentLoaded', () => {
    $('status-form').addEventListener('submit', (event) => { event.preventDefault(); lookup($('ref-input').value, false); });
    $('status-mic').addEventListener('click', startVoice);
    $('r-hear').addEventListener('click', () => current && SadakVoice.speak(headline(current)));
    $('support-button').addEventListener('click', support);
    $('verify-yes').addEventListener('click', () => verify(true));
    $('verify-no').addEventListener('click', () => verify(false));
    window.addEventListener('sadak:language-change', () => { renderMine(); if (current) render(current, false); });

    renderMine();
    window.addEventListener('sadak:account', () => { syncAccount().then(() => { if (!current && SadakMine.list().length) lookup(SadakMine.list()[0].id, false, true); }); });
    const open = (id) => { $('ref-input').value = id; lookup(id, false); };
    // Opening this tab with an id (from the receipt, a shared link or "last complaint") looks it up; plain tab switches keep what is there.
    window.addEventListener('sadak:route', (event) => {
      if (event.detail.tab !== 'status') return;
      const id = event.detail.params.id;
      if (id && id !== (current && current.id)) { open(id); return; }
      // The screen stays mounted between visits, so refresh the list every time it is opened.
      renderMine();
      refreshAll().then(() => { if (!current && SadakMine.list().length) lookup(SadakMine.list()[0].id, false, true); });
    });
    const requested = window.SadakShell && SadakShell.params().id;
    if (requested) open(requested);
    else if (window.SadakAccount && SadakAccount.signedIn()) {
      syncAccount().then(() => { if (SadakMine.list().length) lookup(SadakMine.list()[0].id, false, true); });
    } else if (SadakMine.list().length) {
      // Returning visitors land on their latest complaint; nothing is read aloud until they ask.
      lookup(SadakMine.list()[0].id, false, true);
      refreshAll();
    }
  });
})();
