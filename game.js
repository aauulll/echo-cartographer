(function () {
  'use strict';

  // Data peta
  // '#' dinding, '.' lantai, '~' absorber, 'S' mulai, 'E' keluar
  const MAPS = [
    { id: 'teluk', name: 'Teluk Gema', pulses: 14, grid: [
      '#################',
      '#S#.............#',
      '#.#.#.#.#.#######',
      '#...#...#.~~~~~.#',
      '###.#.#########.#',
      '#.#.#.#...#.....#',
      '#.#.#.#.#~#~#.#.#',
      '#.#.....#~~~#...#',
      '#.###########.#.#',
      '#..............E#',
      '#################',
    ] },
    { id: 'karst', name: 'Gua Karst', pulses: 18, grid: [
      '#####################',
      '#S..#...#...........#',
      '###~#~#.#####.#####.#',
      '#~#~#~#.#.....#.#...#',
      '#~#~#~#.#.#####.#.###',
      '#...#.....#...#.....#',
      '#.###.#####.#.#.###.#',
      '#...#.......#.#.....#',
      '###~#~###.#.#.#.###.#',
      '#~#~#~~~..#.#.....#.#',
      '#~#~#######.#.#####.#',
      '#.~~~~~.....#......E#',
      '#####################',
    ] },
    { id: 'palung', name: 'Palung Sunyi', pulses: 24, grid: [
      '###########################',
      '#S#.......#..~~~~~#.#.....#',
      '#.#~###.###.###~#~#.#.#.###',
      '#.#~~~#......~~~#~~~#.#...#',
      '#.###########.#.#####.#.#.#',
      '#...#.......#...~~~~~...#.#',
      '###.#.#####.#############.#',
      '#.#...#.....#...#...~~~~~.#',
      '#.#.#.#.#####~#.#.#######.#',
      '#.#...#.#~~~~~#.#...~~~~#.#',
      '#.#.#.#.#~#####.###.###~#.#',
      '#...#.#...#...#...#.~~#~#.#',
      '#.###.#####~#####.#####.#.#',
      '#.#...#.~~~~~...#.......#.#',
      '#.#.###.#####.###########.#',
      '#...........#............E#',
      '###########################',
    ] },
  ];

  // Konstanta (satuan: petak & detik)
  const RADIUS = 0.28;
  const SPEED = 3.2;
  const WAVE_SPEED = 11;
  const WAVE_TAIL = 0.9;        // panjang ekor di belakang muka gelombang
  const COOLDOWN = 0.45;
  const RAYS = 240;
  const MAX_BOUNCES = 5;
  const MIN_ENERGY = 0.08;
  const LOSS_AIR = 0.035;       // redaman per petak
  const LOSS_ABSORBER = 0.16;
  const BOUNCE_WALL = 0.75;     // sisa energi setelah memantul
  const BOUNCE_ABSORBER = 0.3;
  const ECHO_LIFE = 7;

  const KEYS = {
    KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down',
    KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right',
  };

  // DOM
  const $ = (id) => document.getElementById(id);
  const canvas = $('view');
  const ctx = canvas.getContext('2d');
  const ui = {
    stage: $('stage'), pulses: $('pulses'), time: $('time'), best: $('best'),
    maps: $('maps'), hint: $('hint'), overlay: $('overlay'), resultText: $('result-text'),
  };
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  // State
  const view = { scale: 1, ox: 0, oy: 0, width: 0, height: 0 };
  const keyHeld = new Set();
  const touchHeld = new Map();  // pointerId -> arah
  let level;                    // peta yang sedang dimainkan
  let state;
  let lastFrame = null;

  // Peta
  function parseMap(index) {
    const def = MAPS[index];
    const level = { index, def, w: def.grid[0].length, h: def.grid.length };
    def.grid.forEach((row, y) => {
      const x1 = row.indexOf('S');
      const x2 = row.indexOf('E');
      if (x1 >= 0) level.start = { x: x1 + 0.5, y: y + 0.5 };
      if (x2 >= 0) level.exit = { x: x2, y };
    });
    return level;
  }

  const cellAt = (x, y) => (level.def.grid[y] && level.def.grid[y][x]) || '#';
  const isWall = (x, y) => cellAt(x, y) === '#';

  function loadLevel(index) {
    level = parseMap(index);
    state = {
      x: level.start.x, y: level.start.y,
      pulses: level.def.pulses,
      time: 0, clock: 0, cooldown: 0,
      started: false, done: false,
      waves: [],
      echoes: new Map(),
      exitSeen: 0,
    };
    ui.overlay.hidden = true;
    ui.hint.textContent = `${level.def.name}: tekan spasi atau klik untuk memindai.`;
    Array.from(ui.maps.children).forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
    resize();
    updateHud();
  }

  // Best time
  const storageKey = () => `echo-cartographer:best:${level.def.id}`;

  function readBest() {
    try {
      const value = parseFloat(localStorage.getItem(storageKey()));
      return Number.isFinite(value) && value > 0 ? value : null;
    } catch (err) {
      return null;
    }
  }

  function saveBest(value) {
    try {
      localStorage.setItem(storageKey(), String(value));
    } catch (err) {
      // Penyimpanan diblokir: game tetap jalan tanpa rekor.
    }
  }

  const formatTime = (t) => `${t.toFixed(1)}s`;

  function updateHud() {
    const best = readBest();
    ui.pulses.textContent = `${state.pulses}/${level.def.pulses}`;
    ui.pulses.classList.toggle('low', state.pulses <= 3);
    ui.time.textContent = formatTime(state.time);
    ui.best.textContent = best === null ? '--' : formatTime(best);
  }

  // Sonar
  // Telusuri satu sinar dengan DDA; pantulkan saat mengenai dinding.
  function castRay(ox, oy, angle, segments, hits) {
    let dx = Math.cos(angle);
    let dy = Math.sin(angle);
    let x = ox;
    let y = oy;
    let cx = Math.floor(x);
    let cy = Math.floor(y);
    let dist = 0;
    let energy = 1;
    let bounces = 0;

    while (energy > MIN_ENERGY && bounces <= MAX_BOUNCES) {
      const tx = dx === 0 ? Infinity : (cx + (dx > 0 ? 1 : 0) - x) / dx;
      const ty = dy === 0 ? Infinity : (cy + (dy > 0 ? 1 : 0) - y) / dy;
      const vertical = tx < ty;  // menabrak garis grid vertikal?
      const t = Math.max(0, vertical ? tx : ty);
      const absorbing = cellAt(cx, cy) === '~';
      const nx = x + dx * t;
      const ny = y + dy * t;

      segments.push({ x1: x, y1: y, x2: nx, y2: ny, d: dist, len: t, energy, absorbing, cx, cy });
      dist += t;
      energy -= t * (absorbing ? LOSS_ABSORBER : LOSS_AIR);
      x = nx;
      y = ny;

      const nextX = vertical ? cx + Math.sign(dx) : cx;
      const nextY = vertical ? cy : cy + Math.sign(dy);
      if (!isWall(nextX, nextY)) {
        cx = nextX;
        cy = nextY;
        continue;
      }
      if (energy <= MIN_ENERGY) break;

      hits.push({ x, y, d: dist, energy, vertical, absorbing });
      energy *= absorbing ? BOUNCE_ABSORBER : BOUNCE_WALL;
      bounces += 1;
      if (vertical) dx = -dx;
      else dy = -dy;
    }
  }

  function emitPulse() {
    if (state.done || state.cooldown > 0) return;
    if (state.pulses === 0) {
      ui.hint.textContent = 'Pulsa habis. Lanjut dari ingatan, atau tekan R untuk ulang.';
      return;
    }
    state.pulses -= 1;
    state.cooldown = COOLDOWN;
    state.started = true;
    ui.hint.textContent = '';

    const hits = [];
    const rays = Array.from({ length: RAYS }, (_, i) => {
      const segments = [];
      castRay(state.x, state.y, (i / RAYS) * Math.PI * 2, segments, hits);
      return segments;
    });
    const segments = rays.flat();
    hits.sort((a, b) => a.d - b.d);
    const reach = segments.reduce((max, s) => Math.max(max, s.d + s.len), 0);
    const wave = { born: state.clock, rays, segments, hits, next: 0, reach };

    // Gerak dikurangi: tampilkan hasil pindaian seketika tanpa animasi gelombang.
    if (motionQuery.matches) revealWave(wave, Infinity);
    else state.waves.push(wave);
    updateHud();
  }

  // Ubah pantulan yang sudah terjangkau gelombang menjadi jejak di peta.
  function revealWave(wave, radius) {
    while (wave.next < wave.hits.length && wave.hits[wave.next].d <= radius) {
      const hit = wave.hits[wave.next++];
      const key = `${Math.round(hit.x * 8)},${Math.round(hit.y * 8)}`;
      const old = state.echoes.get(key);
      const strength = Math.max(hit.energy, old ? old.strength * fade(old) : 0);
      state.echoes.set(key, { ...hit, strength, born: state.clock });
    }
    const exitHit = wave.segments.some((s) =>
      s.cx === level.exit.x && s.cy === level.exit.y && s.d <= radius);
    if (exitHit) state.exitSeen = state.clock + ECHO_LIFE;
  }

  const fade = (echo) => Math.max(0, 1 - (state.clock - echo.born) / ECHO_LIFE);

  // Gerak & tabrakan
  function isHeld(dir) {
    if (keyHeld.size && [...keyHeld].some((code) => KEYS[code] === dir)) return true;
    return [...touchHeld.values()].includes(dir);
  }

  // Dorong lingkaran keluar dari dinding sepanjang normal, sehingga meluncur di sudut.
  function resolveCollisions() {
    const gx = Math.floor(state.x);
    const gy = Math.floor(state.y);
    for (let y = gy - 1; y <= gy + 1; y += 1) {
      for (let x = gx - 1; x <= gx + 1; x += 1) {
        if (!isWall(x, y)) continue;
        const px = Math.max(x, Math.min(state.x, x + 1));
        const py = Math.max(y, Math.min(state.y, y + 1));
        const dx = state.x - px;
        const dy = state.y - py;
        const d = Math.hypot(dx, dy);
        if (d > 0 && d < RADIUS) {
          state.x += (dx / d) * (RADIUS - d);
          state.y += (dy / d) * (RADIUS - d);
        }
      }
    }
  }

  function move(dt) {
    const mx = Number(isHeld('right')) - Number(isHeld('left'));
    const my = Number(isHeld('down')) - Number(isHeld('up'));
    if (!mx && !my) return;
    state.started = true;

    const length = Math.hypot(mx, my);
    const steps = Math.ceil((SPEED * dt) / 0.08) || 1;
    const step = (SPEED * dt) / steps / length;
    for (let i = 0; i < steps; i += 1) {
      state.x += mx * step;
      state.y += my * step;
      resolveCollisions();
    }
  }

  function checkExit() {
    const { exit } = level;
    if (Math.hypot(state.x - exit.x - 0.5, state.y - exit.y - 0.5) > 0.45) return;

    state.done = true;
    state.waves = [];
    releaseAll();

    const time = Math.round(state.time * 10) / 10;
    const best = readBest();
    const record = best === null || time < best;
    if (record) saveBest(time);

    const used = level.def.pulses - state.pulses;
    ui.resultText.textContent =
      `Waktu ${formatTime(time)} · ${used} pulsa\n` +
      (record ? 'Rekor baru!' : `Terbaik: ${formatTime(best)}`);
    ui.hint.textContent = '';
    ui.overlay.hidden = false;
    $('next').focus();
    updateHud();
  }

  // Render
  function resize() {
    const dpr = window.devicePixelRatio || 1;
    view.width = ui.stage.clientWidth;
    view.height = ui.stage.clientHeight;
    canvas.width = Math.round(view.width * dpr);
    canvas.height = Math.round(view.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    view.scale = Math.max(1, Math.min((view.width - 24) / level.w, (view.height - 40) / level.h));
    view.ox = (view.width - level.w * view.scale) / 2;
    view.oy = (view.height - 20 - level.h * view.scale) / 2;
  }

  const sx = (x) => view.ox + x * view.scale;
  const sy = (y) => view.oy + y * view.scale;

  function line(x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(sx(x1), sy(y1));
    ctx.lineTo(sx(x2), sy(y2));
    ctx.stroke();
  }

  function circle(x, y, r) {
    ctx.beginPath();
    ctx.arc(sx(x), sy(y), r * view.scale, 0, Math.PI * 2);
  }

  // Posisi satu sinar setelah menempuh jarak tertentu (null bila sudah padam).
  function pointOnRay(segments, distance) {
    const s = segments.find((seg) => distance >= seg.d && distance < seg.d + seg.len);
    if (!s) return null;
    const t = (distance - s.d) / s.len;
    return {
      x: s.x1 + (s.x2 - s.x1) * t,
      y: s.y1 + (s.y2 - s.y1) * t,
      energy: s.energy,
      absorbing: s.absorbing,
    };
  }

  // Muka gelombang: sambungkan titik sinar bertetangga, plus dua riak di belakangnya.
  function drawWaves() {
    ctx.lineWidth = 1;
    state.waves.forEach((wave) => {
      const radius = (state.clock - wave.born) * WAVE_SPEED;
      [0, WAVE_TAIL / 2, WAVE_TAIL].forEach((lag, ring) => {
        const points = wave.rays.map((ray) => pointOnRay(ray, radius - lag));
        points.forEach((p, i) => {
          const q = points[(i + 1) % points.length];
          // Lewati celah: sinar yang sudah berpisah jauh tidak disambung.
          if (!p || !q || Math.hypot(p.x - q.x, p.y - q.y) > 0.7) return;
          ctx.strokeStyle = p.absorbing ? '#ffb020' : '#38f5ff';
          ctx.globalAlpha = p.energy * (0.8 - ring * 0.3);
          line(p.x, p.y, q.x, q.y);
        });
      });
    });
  }

  // Jejak pantulan membentuk garis dinding; absorber berwarna jingga.
  function drawEchoes() {
    ctx.lineWidth = 2;
    state.echoes.forEach((echo, key) => {
      const life = fade(echo);
      if (life === 0) {
        state.echoes.delete(key);
        return;
      }
      ctx.strokeStyle = echo.absorbing ? '#ffb020' : '#8ffaff';
      ctx.globalAlpha = Math.min(1, 0.25 + echo.strength) * Math.sqrt(life);
      const half = 0.1;
      if (echo.vertical) line(echo.x, echo.y - half, echo.x, echo.y + half);
      else line(echo.x - half, echo.y, echo.x + half, echo.y);
    });
  }

  function drawExit() {
    const left = state.exitSeen - state.clock;
    if (left <= 0 && !state.done) return;
    ctx.globalAlpha = state.done ? 1 : Math.min(1, left / 2);
    ctx.strokeStyle = '#b6ff3b';
    ctx.lineWidth = 2;
    const { x, y } = level.exit;
    ctx.strokeRect(sx(x + 0.18), sy(y + 0.18), view.scale * 0.64, view.scale * 0.64);
    circle(x + 0.5, y + 0.5, 0.12);
    ctx.stroke();
  }

  function drawPlayer() {
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    circle(state.x, state.y, RADIUS * 0.7);
    ctx.fill();
    ctx.strokeStyle = '#38f5ff';
    ctx.lineWidth = 1;
    circle(state.x, state.y, RADIUS);
    ctx.stroke();
  }

  function render() {
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, view.width, view.height);
    ctx.strokeStyle = '#15303d';
    ctx.lineWidth = 1;
    ctx.strokeRect(view.ox, view.oy, level.w * view.scale, level.h * view.scale);
    drawWaves();
    drawEchoes();
    drawExit();
    drawPlayer();
    ctx.globalAlpha = 1;
  }

  // Loop
  function frame(now) {
    const dt = lastFrame === null ? 0 : Math.min((now - lastFrame) / 1000, 0.1);
    lastFrame = now;
    state.clock += dt;

    if (!state.done) {
      state.cooldown = Math.max(0, state.cooldown - dt);
      move(dt);
      if (state.started) {
        state.time += dt;
        ui.time.textContent = formatTime(state.time);
      }
      state.waves = state.waves.filter((wave) => {
        const radius = (state.clock - wave.born) * WAVE_SPEED;
        revealWave(wave, radius);
        return radius - WAVE_TAIL < wave.reach;
      });
      checkExit();
    }

    render();
    requestAnimationFrame(frame);
  }

  // Input
  function releaseAll() {
    keyHeld.clear();
    touchHeld.clear();
    document.querySelectorAll('.pad .active').forEach((b) => b.classList.remove('active'));
  }

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const onButton = e.target instanceof HTMLButtonElement;

    if (KEYS[e.code]) {
      e.preventDefault();
      if (!state.done) keyHeld.add(e.code);
    } else if (e.code === 'Space') {
      if (onButton && !e.repeat) return;  // biarkan spasi menekan tombol
      e.preventDefault();
      if (!e.repeat) emitPulse();
    } else if (e.code === 'KeyR' && !e.repeat) {
      loadLevel(level.index);
    }
  });
  window.addEventListener('keyup', (e) => keyHeld.delete(e.code));
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', () => {
    releaseAll();
    lastFrame = null;  // waktu tidak berjalan saat tab tersembunyi
  });

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (document.activeElement) document.activeElement.blur();
    emitPulse();
  });

  document.querySelectorAll('.pad [data-dir]').forEach((button) => {
    button.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      button.setPointerCapture(e.pointerId);
      touchHeld.set(e.pointerId, button.dataset.dir);
      button.classList.add('active');
    });
    const release = (e) => {
      touchHeld.delete(e.pointerId);
      button.classList.remove('active');
    };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) =>
      button.addEventListener(type, release));
  });
  $('ping').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    emitPulse();
  });
  $('ping').addEventListener('click', (e) => {
    if (e.detail === 0) emitPulse();  // aktivasi lewat keyboard
  });
  document.querySelector('.pad').addEventListener('contextmenu', (e) => e.preventDefault());

  // Tombol menu: lepas fokus setelah diklik agar spasi kembali mengirim pulsa.
  function onPress(button, action) {
    button.addEventListener('click', () => {
      button.blur();
      action();
    });
  }

  MAPS.forEach((map, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = String(i + 1);
    button.title = map.name;
    button.setAttribute('aria-label', `Peta ${i + 1}: ${map.name}`);
    onPress(button, () => loadLevel(i));
    ui.maps.appendChild(button);
  });
  onPress($('restart'), () => loadLevel(level.index));
  onPress($('again'), () => loadLevel(level.index));
  onPress($('next'), () => loadLevel((level.index + 1) % MAPS.length));

  // Mulai
  loadLevel(0);
  new ResizeObserver(resize).observe(ui.stage);
  requestAnimationFrame(frame);
})();