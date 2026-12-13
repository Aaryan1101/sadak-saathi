/* Citizen accounts: sign up, sign in, the Account page and Preferences & privacy.
 * The screens are full-screen pages above the tabs (#/login, #/signup, #/account, #/settings).
 * The session token lives on this phone; complaints filed while signed in carry it, which is what
 * lets "My reports" follow a person across phones. */
(function () {
  'use strict';

  const SESSION_KEY = 'sadak.session';
  const CONTACTS_KEY = 'sadakSaathi:contacts';
  const PAGES = ['login', 'signup', 'account', 'settings'];
  const NEEDS_SIGN_IN = ['account', 'settings'];
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (id) => document.getElementById(id);
  const t = (key, vars) => (window.SadakI18n ? window.SadakI18n.t(key, vars) : key);

  let session = null;
  try { session = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (error) { session = null; }
  let openPage = null;

  const save = () => {
    try { if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session)); else localStorage.removeItem(SESSION_KEY); } catch (error) { /* storage full */ }
    window.dispatchEvent(new CustomEvent('sadak:account'));
  };

  async function call(path, { method = 'GET', body } = {}) {
    const response = await fetch(path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(session ? { Authorization: `Bearer ${session.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || t('err.network'));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  const toast = (message) => {
    const node = $('toast');
    if (!node) return;
    node.textContent = message; node.hidden = false;
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(() => { node.hidden = true; }, 3500);
  };

  function setMessage(node, message) { node.hidden = !message; node.textContent = message || ''; }

  // ---- what an account changes in the app --------------------------------------------------------

  const VOICE_CODE = { English: 'en-IN', Hindi: 'hi-IN', Hinglish: 'en-IN' };

  function applyProfile(user) {
    if (!user || !window.SadakVoice) return;
    SadakVoice.setMuted(!user.settings.readback);
    const code = VOICE_CODE[user.language];
    if (code && SadakVoice.getLanguage() !== code) SadakVoice.setLanguage(code);
  }

  // ---- routing ---------------------------------------------------------------------------------

  const currentName = () => window.location.hash.replace(/^#\/?/, '').split('?')[0];

  function render(name) {
    if (name === 'account') renderAccount();
    if (name === 'settings') renderSettings();
    if (name === 'login') { setMessage($('login-message'), ''); }
    if (name === 'signup') { setMessage($('signup-message'), ''); }
  }

  function show(name) {
    const page = $(`page-${name}`);
    if (openPage === name) { render(name); return; }
    const previous = openPage;
    openPage = name;
    document.body.dataset.page = name;
    page.hidden = false;
    page.scrollTop = 0;
    render(name);
    if (!reduce) {
      page.animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], { duration: 300, easing: 'cubic-bezier(.2,0,0,1)' });
    }
    if (previous) window.setTimeout(() => { if (openPage !== previous) $(`page-${previous}`).hidden = true; }, reduce ? 0 : 300);
    const first = page.querySelector('input:not([type=checkbox])');
    if (first && !previous && (name === 'login' || name === 'signup')) window.setTimeout(() => first.focus({ preventScroll: true }), 320);
  }

  function hideAll() {
    if (!openPage) return;
    const page = $(`page-${openPage}`);
    openPage = null;
    delete document.body.dataset.page;
    const done = () => { if (!openPage) PAGES.forEach((name) => { $(`page-${name}`).hidden = true; }); };
    if (reduce) { done(); return; }
    page.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(100%)' }], { duration: 240, easing: 'cubic-bezier(.2,0,0,1)' }).onfinish = done;
  }

  function route() {
    const name = currentName();
    if (!PAGES.includes(name)) { hideAll(); return; }
    if (NEEDS_SIGN_IN.includes(name) && !session) { window.location.replace('#/login'); return; }
    if ((name === 'login' || name === 'signup') && session) { window.location.replace('#/account'); return; }
    show(name);
  }

  function syncLink() {
    const link = $('account-link');
    link.setAttribute('href', session ? '#/account' : '#/login');
  }

  // Complaints filed from this phone before signing in are attached to the account (the phone proves it with their tokens).
  async function claimLocal() {
    if (!session || !window.SadakMine) return;
    const items = SadakMine.list().filter((item) => item.token && !item.claimed).map((item) => ({ id: item.id, token: item.token }));
    if (!items.length) return;
    try {
      await call('/api/me/claim', { method: 'POST', body: { items } });
      items.forEach((item) => SadakMine.patch(item.id, { claimed: true }));
      window.dispatchEvent(new CustomEvent('sadak:account'));
    } catch (error) { /* offline: tried again next start */ }
  }

  // ---- sign up / sign in -------------------------------------------------------------------------

  async function finish(result, destination) {
    session = { token: result.token, user: result.user };
    save();
    claimLocal();
    applyProfile(result.user);
    syncLink();
    window.location.hash = destination;
  }

  function busy(button, on) { button.disabled = on; button.setAttribute('aria-busy', String(on)); }

  async function onLogin(event) {
    event.preventDefault();
    const message = $('login-message');
    setMessage(message, '');
    const id = $('login-id').value.trim();
    const password = $('login-password').value;
    if (!id || !password) { setMessage(message, t('auth.fill')); return; }
    busy($('login-submit'), true);
    try {
      const result = await call('/api/auth/login', { method: 'POST', body: { id, password } });
      $('login-password').value = '';
      await finish(result, '#/report');
    } catch (error) {
      setMessage(message, error.status ? error.message : t('err.network'));
    } finally { busy($('login-submit'), false); }
  }

  async function onSignup(event) {
    event.preventDefault();
    const message = $('signup-message');
    setMessage(message, '');
    const chosen = document.querySelector('#signup-langs [aria-checked="true"]');
    const body = {
      name: $('signup-name').value, phone: $('signup-phone').value, email: $('signup-email').value,
      ward: $('signup-ward').value, password: $('signup-password').value, language: chosen ? chosen.dataset.lang : 'Hinglish',
    };
    if (!body.name.trim() || !body.phone.trim() || !body.password) { setMessage(message, t('auth.fill')); return; }
    busy($('signup-submit'), true);
    try {
      const result = await call('/api/auth/signup', { method: 'POST', body });
      $('signup-password').value = '';
      await finish(result, '#/account');
    } catch (error) {
      setMessage(message, error.status ? error.message : t('err.network'));
    } finally { busy($('signup-submit'), false); }
  }

  // ---- account page --------------------------------------------------------------------------------

  const formatPhone = (phone) => (phone ? `+91 ${phone.slice(0, 5)} ${phone.slice(5)}` : '');

  function renderAccount() {
    const user = session.user;
    $('acct-initial').textContent = (user.name || '?').trim().charAt(0).toUpperCase();
    $('acct-name').textContent = user.name;
    $('acct-phone').textContent = formatPhone(user.phone);
    $('acct-ward').textContent = user.ward || '';
    $('acct-email').textContent = user.email || t('acct.noEmail');
    $('acct-lang').textContent = t(`lang.${user.language}`);
    let list = [];
    try { list = JSON.parse(localStorage.getItem(CONTACTS_KEY) || '[]'); } catch (error) { list = []; }
    $('acct-contacts').textContent = list.length ? `${list.map((c) => c.name).join(', ')} · ${list.length} / 3` : t('acct.noContacts');
    $('acct-reports').textContent = t('acct.reportsLoading');
    call('/api/me/complaints').then((data) => {
      $('acct-reports').textContent = t('acct.reportsSub', { n: data.submitted, m: data.resolved });
    }).catch((error) => {
      if (error.status === 401) { expire(); return; }
      $('acct-reports').textContent = t('acct.reportsOffline');
    });
  }

  function expire() {
    session = null; save(); syncLink();
    if (PAGES.includes(currentName())) window.location.replace('#/login');
  }

  function renderSettings() {
    const settings = { ...session.user.settings, readback: !SadakVoice.isMuted() };
    document.querySelectorAll('[data-setting]').forEach((input) => { input.checked = Boolean(settings[input.dataset.setting]); });
    $('delete-confirm').hidden = true;
    $('delete-label').textContent = t('set.delete');
    $('delete-password').value = '';
    deleteArmed = false;
  }

  async function onSetting(event) {
    const input = event.target.closest('[data-setting]');
    if (!input) return;
    const name = input.dataset.setting;
    session.user.settings[name] = input.checked;
    save();
    if (name === 'readback') SadakVoice.setMuted(!input.checked);
    try {
      const data = await call('/api/me', { method: 'PATCH', body: { settings: { [name]: input.checked } } });
      session.user = data.user; save();
    } catch (error) {
      if (error.status === 401) expire();
      else toast(t('err.network'));
    }
  }

  let deleteArmed = false;
  async function onDelete() {
    const message = $('delete-message');
    if (!deleteArmed) {
      deleteArmed = true;
      $('delete-confirm').hidden = false;
      $('delete-label').textContent = t('set.deleteConfirm');
      $('delete-password').focus({ preventScroll: true });
      return;
    }
    const password = $('delete-password').value;
    if (!password) { setMessage(message, t('auth.fill')); return; }
    try {
      await call('/api/me', { method: 'DELETE', body: { password } });
      session = null; if (window.SadakMine) SadakMine.dropServerOnly(); save(); syncLink();
      toast(t('set.deleted'));
      window.location.hash = '#/login';
    } catch (error) {
      setMessage(message, error.status ? error.message : t('err.network'));
    }
  }

  function signOut() {
    session = null; if (window.SadakMine) SadakMine.dropServerOnly(); save(); syncLink();
    window.location.hash = '#/login';
  }

  // ---- start up -------------------------------------------------------------------------------------

  document.addEventListener('DOMContentLoaded', () => {
    syncLink();
    $('login-form').addEventListener('submit', onLogin);
    $('signup-form').addEventListener('submit', onSignup);
    $('signout').addEventListener('click', signOut);
    $('delete-account').addEventListener('click', onDelete);
    $('page-settings').addEventListener('change', onSetting);
    $('signup-langs').addEventListener('click', (event) => {
      const chip = event.target.closest('[data-lang]');
      if (!chip) return;
      $('signup-langs').querySelectorAll('[data-lang]').forEach((other) => other.setAttribute('aria-checked', String(other === chip)));
    });
    document.querySelectorAll('[data-toggle-password]').forEach((button) => button.addEventListener('click', () => {
      const input = $(button.dataset.togglePassword);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.firstElementChild.textContent = t(show ? 'auth.hide' : 'auth.show');
      button.firstElementChild.dataset.i18n = show ? 'auth.hide' : 'auth.show';
    }));
    document.querySelectorAll('[data-page-back]').forEach((button) => button.addEventListener('click', () => { window.location.hash = '#/report'; }));
    if (window.SadakOnBack) {
      window.SadakOnBack(() => {
        if (!openPage) return false;
        // Settings returns to Account; every other page returns to the Report tab.
        window.location.hash = openPage === 'settings' ? '#/account' : '#/report';
        return true;
      }, true);
    }
    window.addEventListener('hashchange', route);
    window.addEventListener('sadak:route', route);
    window.addEventListener('sadak:language-change', () => { if (openPage) render(openPage); });
    window.addEventListener('sadak:mute-change', () => { if (openPage === 'settings') renderSettings(); });
    route();
    if (session) {
      claimLocal();
      call('/api/me').then((data) => { session.user = data.user; save(); if (openPage) render(openPage); }).catch((error) => { if (error.status === 401) expire(); });
    }
  });

  window.SadakAccount = {
    signedIn: () => Boolean(session),
    user: () => (session ? session.user : null),
    authHeader: () => (session ? { Authorization: `Bearer ${session.token}` } : {}),
    /** The signed-in person's complaints from the server, newest first; null when signed out or offline. */
    async complaints() {
      if (!session) return null;
      try { return (await call('/api/me/complaints')).complaints; } catch (error) { if (error.status === 401) expire(); return null; }
    },
  };
})();
