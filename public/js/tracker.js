/* The page a family member opens from the alert text: /track/<token>.
 * Shows where the rider is and whether it is an emergency, in Hindi and English together. */
(function () {
  'use strict';

  const token = decodeURIComponent(window.location.pathname.split('/').filter(Boolean).pop() || '');
  const $ = (id) => document.getElementById(id);
  let map = null;
  let marker = null;
  let line = null;
  let tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  const WORDS = {
    sos: ['सहायता का अनुरोध', 'Asked for help'],
    crash: ['संभावित एक्सीडेंट', 'Possible road accident'],
    test: ['परीक्षण (असली आपात स्थिति नहीं)', 'TEST (not a real emergency)'],
  };

  function ago(iso) {
    const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (seconds < 60) return `${seconds} सेकंड पहले | ${seconds}s ago`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 120) return `${minutes} मिनट पहले | ${minutes} min ago`;
    return `${Math.round(minutes / 60)} घंटे पहले | ${Math.round(minutes / 60)} h ago`;
  }

  function render(data) {
    const [hi, en] = WORDS[data.kind] || WORDS.sos;
    const who = data.name ? `${data.name} — ` : '';
    $('t-title').textContent = `${who}${hi} | ${en}`;
    const status = $('t-status');
    if (data.status === 'resolved') {
      status.className = 'notice ok';
      status.textContent = 'वे सुरक्षित हैं। | They say they are safe.';
    } else {
      status.className = data.kind === 'test' ? 'notice warn' : 'notice bad';
      status.textContent = data.kind === 'test'
        ? 'यह सिर्फ़ एक परीक्षण है। | This is only a test.'
        : 'कृपया तुरंत फ़ोन करें, और ज़रूरत हो तो 112 पर कॉल करें। | Please call them now, and call 112 if you cannot reach them.';
    }
    $('t-updated').textContent = `अपडेट | Updated: ${ago(data.updatedAt)}${data.speedKmh != null ? ` · ${data.speedKmh} km/h` : ''}`;
    if (typeof data.lat !== 'number') return;
    $('t-open').href = `https://maps.google.com/?q=${data.lat},${data.lng}`;
    if (!window.L) return;
    const here = [data.lat, data.lng];
    if (!map) {
      map = window.L.map($('t-map'), { zoomControl: true }).setView(here, 16);
      window.L.tileLayer(tileUrl, { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
      marker = window.L.circleMarker(here, { radius: 11, color: '#b42318', fillColor: '#b42318', fillOpacity: 0.85 }).addTo(map);
      line = window.L.polyline([], { color: '#b42318', weight: 3, opacity: 0.6 }).addTo(map);
    }
    marker.setLatLng(here);
    line.setLatLngs((data.trail || []).map((point) => [point.lat, point.lng]));
    map.panTo(here);
  }

  async function poll() {
    try {
      const response = await fetch(`/api/safety/track/${encodeURIComponent(token)}`, { cache: 'no-store' });
      if (response.status === 404 || response.status === 410) {
        $('t-title').textContent = 'लिंक मान्य नहीं | Link not valid';
        $('t-status').textContent = response.status === 410 ? 'यह लिंक समाप्त हो चुका है। | This link has expired.' : 'यह लिंक सही नहीं है। | This link is not correct.';
        return;
      }
      if (response.ok) render(await response.json());
    } catch (error) { /* offline: keep what is on screen and try again */ }
    window.setTimeout(poll, 5000);
  }

  (async function start() {
    try {
      const config = await (await fetch('/api/voice-config')).json();
      if (config.mapTileUrl) tileUrl = config.mapTileUrl;
    } catch (error) { /* default tiles */ }
    poll();
  })();
})();
