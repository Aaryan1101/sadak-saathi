/* The voice stage as liquid. Two bodies of fluid share one canvas:
 *  - a blob around the mic: three layers whose edge is a sum of travelling waves, driven by a spring so
 *    a loud word overshoots and settles like a drop of water instead of snapping to a size;
 *  - a pool along the bottom: a row of springs coupled to their neighbours (a 1D wave equation), kicked
 *    by sudden rises in the voice, so it slops from side to side and calms down on its own.
 * Both follow SadakVoice.level, the smoothed loudness of whatever is listening. With no signal they idle. */
(function () {
  'use strict';

  const stage = document.querySelector('.stage');
  const mic = document.getElementById('mic');
  if (!stage || !mic) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'fluid';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  stage.prepend(canvas);
  stage.classList.add('fluid-on');

  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const probe = document.createElement('canvas').getContext('2d');
  probe.canvas.width = probe.canvas.height = 1;

  // Canvas cannot always read oklch(): bounce each token through a pixel to get plain rgb.
  function rgb(token, alpha) {
    const css = getComputedStyle(document.documentElement).getPropertyValue(token).trim() || '#f5a700';
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = css;
    probe.fillRect(0, 0, 1, 1);
    const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  let width = 0; let height = 0; let ratio = 1;
  let colours = null; let dark = false;
  function resize() {
    ratio = Math.min(window.devicePixelRatio || 1, 2);
    width = canvas.clientWidth; height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const a = dark ? [0.3, 0.17, 0.09] : [0.5, 0.3, 0.16];
    colours = { accent: a.map((alpha) => rgb('--color-accent', alpha)), pool: [rgb('--color-accent', dark ? 0.34 : 0.42), rgb('--color-accent', dark ? 0.2 : 0.22)], clear: rgb('--color-accent', 0) };
  }
  new ResizeObserver(resize).observe(canvas);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', resize);
  window.addEventListener('sadak:language-change', resize);

  // ---- the blob -------------------------------------------------------------------------
  const spring = { x: 0, v: 0 }; // x: how far the blob is pushed out, v: its speed
  const LAYERS = [
    { scale: 1.16, wobble: 0.34, speed: 1.1, lobes: [2, 3, 5], phase: 0.0, lag: 0 },
    { scale: 1.42, wobble: 0.26, speed: 0.8, lobes: [3, 4, 6], phase: 2.1, lag: 0.05 },
    { scale: 1.7, wobble: 0.2, speed: 0.6, lobes: [2, 5, 7], phase: 4.2, lag: 0.1 },
  ];
  const history = [];

  function blobPath(cx, cy, radius, layer, t, push) {
    const steps = 72;
    ctx.beginPath();
    for (let i = 0; i <= steps; i += 1) {
      const angle = (i / steps) * Math.PI * 2;
      let bump = 0;
      layer.lobes.forEach((lobes, index) => { bump += Math.sin(angle * lobes + t * layer.speed * (index + 1) * 0.7 + layer.phase + index) / (index + 1.4); });
      const r = radius * layer.scale * (1 + 0.025 * bump + push * layer.wobble * bump * 0.3) + radius * push * 0.32;
      const x = cx + Math.cos(angle) * r; const y = cy + Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  // ---- the pool -------------------------------------------------------------------------
  const COLUMNS = 44;
  const surface = Array.from({ length: COLUMNS }, () => ({ y: 0, v: 0 }));
  let lastLevel = 0;

  function stepPool(level) {
    const rise = level - lastLevel;
    lastLevel = level;
    if (rise > 0.05) { // a sudden rise in the voice is a splash at a random place
      const at = Math.floor(Math.random() * COLUMNS);
      surface[at].v -= rise * 22;
      if (surface[at + 1]) surface[at + 1].v -= rise * 10;
      if (surface[at - 1]) surface[at - 1].v -= rise * 10;
    }
    const target = -level * height * 0.16; // the pool also rises with sustained loudness
    for (let pass = 0; pass < 2; pass += 1) {
      for (let i = 0; i < COLUMNS; i += 1) {
        const column = surface[i];
        const left = surface[Math.max(0, i - 1)]; const right = surface[Math.min(COLUMNS - 1, i + 1)];
        const pull = (target - column.y) * 0.035 + (left.y + right.y - 2 * column.y) * 0.28;
        column.v = (column.v + pull) * 0.965;
      }
      surface.forEach((column) => { column.y += column.v; });
    }
  }

  function drawPool(t) {
    const base = height * 0.84;
    [[colours.pool[1], 0.9, 1.4], [colours.pool[0], 1, 0]].forEach(([fill, depth, offset]) => {
      ctx.beginPath();
      ctx.moveTo(0, height);
      for (let i = 0; i < COLUMNS; i += 1) {
        const x = (i / (COLUMNS - 1)) * width;
        const calm = Math.sin(t * 1.3 + i * 0.35 + offset) * 3.4 + Math.sin(t * 0.7 + i * 0.18) * 2.6;
        ctx.lineTo(x, base + surface[i].y * depth + calm);
      }
      ctx.lineTo(width, height);
      ctx.closePath();
      const gradient = ctx.createLinearGradient(0, base - 12, 0, height);
      gradient.addColorStop(0, fill); gradient.addColorStop(1, colours.clear);
      ctx.fillStyle = gradient;
      ctx.fill();
    });
  }

  // ---- frame ----------------------------------------------------------------------------
  let frame = 0; let clock = 0; let previous = 0;
  function draw(now) {
    const dt = Math.min((now - previous) / 1000 || 0.016, 0.05);
    previous = now; clock += dt;
    const level = window.SadakVoice && window.SadakVoice.level ? window.SadakVoice.level : 0;
    const listening = mic.classList.contains('is-listening');
    const working = stage.dataset.state === 'working';

    // Spring toward the voice: stiff enough to follow, loose enough to overshoot a sudden word.
    const target = listening ? 0.08 + level * 0.8 : working ? -0.06 : 0;
    spring.v += ((target - spring.x) * 90 - spring.v * 9) * dt;
    spring.x += spring.v * dt;
    history.push(spring.x); if (history.length > 12) history.shift();

    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
    stepPool(listening ? level : 0);
    drawPool(clock);

    const box = mic.getBoundingClientRect(); const home = canvas.getBoundingClientRect();
    const cx = box.left - home.left + box.width / 2; const cy = box.top - home.top + box.height / 2;
    const radius = box.width / 2;
    for (let index = LAYERS.length - 1; index >= 0; index -= 1) {
      const layer = LAYERS[index];
      const delayed = history[Math.max(0, history.length - 1 - Math.round(layer.lag * 60))] || 0; // outer layers answer later
      blobPath(cx, cy, radius, layer, clock, delayed);
      ctx.fillStyle = colours.accent[index];
      ctx.fill();
    }
    if (!reduce) frame = window.requestAnimationFrame(draw);
  }

  function run() {
    window.cancelAnimationFrame(frame);
    if (document.hidden || !stage.offsetParent) return;
    previous = performance.now();
    frame = window.requestAnimationFrame(draw);
  }

  resize();
  document.addEventListener('visibilitychange', run);
  new IntersectionObserver((entries) => { if (entries[0].isIntersecting) run(); else window.cancelAnimationFrame(frame); }).observe(stage);
  if (reduce) { draw(performance.now()); }
  window.addEventListener('pageshow', run);
})();
