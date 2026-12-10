/* Map helpers on top of vendored Leaflet (no CDN, so the CSP stays strict).
 *   SadakMap.picker(): a draggable pin for "is this exactly the spot?"
 *   SadakMap.overview(): all open complaints and crowd hotspots, for staff.
 * Tiles come from the configured tile server; with no signal the map is blank but the
 * pin and coordinates still work. */
(function () {
  'use strict';

  const INDIA = [22.5, 79];
  const COLORS = { Urgent: '#b42318', High: '#d97706', Normal: '#3b2a5c', Low: '#17703f' };
  let tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  async function loadConfig() {
    try {
      const config = await (await fetch('/api/voice-config')).json();
      if (config.mapTileUrl) tileUrl = config.mapTileUrl;
    } catch (error) { /* keep default */ }
  }
  const configured = loadConfig();

  const available = () => Boolean(window.L);

  function pinIcon(color, size = 26) {
    return window.L.divIcon({
      className: 'pin-icon',
      html: `<span class="pin" data-color="${color}"></span>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size],
    });
  }

  function baseMap(container, center, zoom) {
    const map = window.L.map(container, { zoomControl: true, attributionControl: true, tap: true }).setView(center, zoom);
    window.L.tileLayer(tileUrl, { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
    return map;
  }

  /**
   * @param {HTMLElement} container
   * @param {{onChange:(pos:{lat:number,lng:number})=>void}} options
   */
  async function picker(container, { onChange }) {
    await configured;
    if (!available()) return null;
    const map = baseMap(container, INDIA, 4);
    let marker = null;
    let circle = null;

    function place(lat, lng, accuracy, notify = true) {
      const position = [lat, lng];
      if (!marker) {
        marker = window.L.marker(position, { draggable: true, icon: pinIcon('#b42318', 34), keyboard: true, title: 'Drag to the exact spot' }).addTo(map);
        marker.on('dragend', () => {
          const p = marker.getLatLng();
          onChange({ lat: Number(p.lat.toFixed(6)), lng: Number(p.lng.toFixed(6)) });
        });
      } else {
        marker.setLatLng(position);
      }
      if (circle) { circle.remove(); circle = null; }
      if (accuracy && accuracy > 0) circle = window.L.circle(position, { radius: accuracy, color: '#5b3fa0', weight: 1, fillOpacity: 0.12 }).addTo(map);
      if (notify) onChange({ lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) });
    }

    map.on('click', (event) => place(event.latlng.lat, event.latlng.lng, 0));
    return {
      /** Move the pin (e.g. GPS arrived) without treating it as a manual edit. */
      set(lat, lng, accuracy) {
        place(lat, lng, accuracy, false);
        map.setView([lat, lng], accuracy > 200 ? 16 : 18);
      },
      refresh() { map.invalidateSize(); },
      hasPin: () => Boolean(marker),
    };
  }

  async function overview(container, points, spots, onSelect) {
    await configured;
    if (!available()) return null;
    container.replaceChildren();
    const located = points.filter((point) => typeof point.lat === 'number');
    const center = located.length ? [located[0].lat, located[0].lng] : INDIA;
    const map = baseMap(container, center, located.length ? 14 : 4);
    const bounds = [];
    located.forEach((point) => {
      const marker = window.L.marker([point.lat, point.lng], { icon: pinIcon(COLORS[point.severity] || COLORS.Normal), title: `${point.id} ${point.category}` }).addTo(map);
      marker.bindPopup(`<strong>${point.id}</strong><br>${point.category} · ${point.severity} · ${point.status}<br>${point.landmark || ''}`);
      marker.on('click', () => onSelect && onSelect(point.id));
      bounds.push([point.lat, point.lng]);
    });
    spots.forEach((spot) => {
      window.L.circle([spot.lat, spot.lng], { radius: 110, color: '#b42318', weight: 2, fillOpacity: 0.15 })
        .bindPopup(`<strong>Crowd hotspot</strong><br>${spot.category}: ${spot.people} people flagged it${spot.hasComplaint ? ` (see ${spot.complaintId})` : ' — no complaint filed yet'}`)
        .addTo(map);
      bounds.push([spot.lat, spot.lng]);
    });
    if (bounds.length > 1) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 17 });
    window.setTimeout(() => map.invalidateSize(), 100);
    return map;
  }

  window.SadakMap = { available, picker, overview };
})();
