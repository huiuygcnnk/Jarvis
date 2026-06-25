/* =====================================================================
   J.A.R.V.I.S — ambient HUD field
   Depth-layered drifting nodes with proximity links. Capped for mobile.
   Reads the live theme accent from CSS so it recolours with the theme.
   ===================================================================== */
(function () {
  'use strict';
  const canvas = document.getElementById('particleCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d', { alpha: true });

  let W, H, DPR, nodes = [], accent = [42, 212, 255];
  let running = true, raf = null;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function readAccent() {
    const v = getComputedStyle(document.body).getPropertyValue('--cyan').trim();
    const m = v.match(/#([0-9a-f]{6})/i);
    if (m) {
      accent = [parseInt(m[1].slice(0,2),16), parseInt(m[1].slice(2,4),16), parseInt(m[1].slice(4,6),16)];
    }
  }

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = canvas.width  = Math.floor(innerWidth  * DPR);
    H = canvas.height = Math.floor(innerHeight * DPR);
    canvas.style.width = innerWidth + 'px';
    canvas.style.height = innerHeight + 'px';
    seed();
  }

  function seed() {
    const area = (W * H) / (DPR * DPR);
    const target = Math.min(72, Math.max(28, Math.floor(area / 16000)));
    nodes = [];
    for (let i = 0; i < target; i++) {
      const depth = Math.random();             // 0 far .. 1 near
      nodes.push({
        x: Math.random() * W,
        y: Math.random() * H,
        vx: (Math.random() - 0.5) * 0.18 * DPR * (0.4 + depth),
        vy: (Math.random() - 0.5) * 0.18 * DPR * (0.4 + depth),
        r: (0.6 + depth * 1.8) * DPR,
        depth,
        tw: Math.random() * Math.PI * 2,        // twinkle phase
      });
    }
  }

  function step() {
    if (!running) return;
    ctx.clearRect(0, 0, W, H);
    const [ar, ag, ab] = accent;
    const linkDist = 120 * DPR;

    // links (only between nearer nodes, cheaper)
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dx = a.x - b.x, dy = a.y - b.y;
        const d2 = dx*dx + dy*dy;
        if (d2 < linkDist * linkDist) {
          const alpha = (1 - Math.sqrt(d2) / linkDist) * 0.14 * Math.min(a.depth, b.depth);
          if (alpha > 0.01) {
            ctx.strokeStyle = `rgba(${ar},${ag},${ab},${alpha})`;
            ctx.lineWidth = 0.6 * DPR;
            ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          }
        }
      }
    }

    // nodes
    for (const n of nodes) {
      n.x += n.vx; n.y += n.vy;
      if (n.x < 0) n.x = W; else if (n.x > W) n.x = 0;
      if (n.y < 0) n.y = H; else if (n.y > H) n.y = 0;
      n.tw += 0.02;
      const tw = 0.5 + 0.5 * Math.sin(n.tw);
      const a = (0.25 + n.depth * 0.55) * (0.6 + tw * 0.4);
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${ar},${ag},${ab},${a})`;
      ctx.shadowColor = `rgba(${ar},${ag},${ab},0.6)`;
      ctx.shadowBlur = 6 * DPR * n.depth;
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    raf = requestAnimationFrame(step);
  }

  function start() { if (!raf && running) step(); }
  function stop()  { running = false; if (raf) cancelAnimationFrame(raf); raf = null; }

  // pause when tab hidden (battery)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else { running = true; start(); }
  });

  window.addEventListener('resize', resize, { passive: true });

  // expose a tiny API for theme + toggle
  window.JarvisField = {
    refreshAccent() { readAccent(); },
    setEnabled(on) { canvas.style.display = on ? 'block' : 'none'; running = on; if (on) start(); else stop(); }
  };

  readAccent();
  resize();
  if (!reduce) start();
  else { // static single paint for reduced motion
    step(); stop(); running = false;
  }
})();
