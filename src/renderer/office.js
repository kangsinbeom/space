import { room, staff, plants, seatOf, findPath, officeState } from './office-state.js';

// 늘 같은 무늬가 나오는 작은 난수.
const seeded = seed => () => (seed = seed * 16807 % 2147483647) / 2147483647;

export function createOffice(host, select, now = () => new Date()) {
  const canvas = host.querySelector('canvas'), world = host.querySelector('.office-world');
  const g = canvas.getContext('2d');
  canvas.width = room.width; canvas.height = room.height;
  const actors = new Map(), positions = new Map();
  let view = officeState({ projects: [] }, now()), frame, last = 0, scale = 1;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  for (const e of staff) {
    const button = document.createElement('button');
    button.className = 'office-actor'; button.type = 'button'; button.dataset.employee = e.id;
    button.addEventListener('click', () => select(e.id)); world.append(button); actors.set(e.id, button);
  }
  const rect = (color, x, y, w, h) => { g.fillStyle = color; g.fillRect(Math.round(x), Math.round(y), w, h); };
  function box(x, y, w, h, color, high = '#ffffff30', low = '#00000030') {
    rect('#3b2417', x - 1, y - 1, w + 2, h + 2); rect(color, x, y, w, h); rect(high, x, y, w, 1); rect(low, x, y + h - 1, w, 1);
  }
  function blob(color, x, y, rx, ry) {
    for (let j = -Math.floor(ry); j <= ry; j++) { const w = Math.round(rx * Math.sqrt(Math.max(0, 1 - j * j / (ry * ry)))); rect(color, x - w, y + j, w * 2, 1); }
  }
  function plant(x, y) {
    rect('#00000022', x - 7, y + 7, 15, 3); box(x - 5, y, 11, 8, '#c06a43', '#dc8a5c', '#94492c');
    blob('#2c5a35', x, y - 7, 9, 9); blob('#437f45', x - 1, y - 9, 7, 6); blob('#69a555', x - 3, y - 11, 3, 3);
    rect('#2c5a35', x + 3, y - 9, 1, 6); rect('#2c5a35', x - 2, y - 6, 1, 5);
  }
  function shelf(x, w) {
    const random = seeded(x * 13 + 7); box(x, 12, w, 34, '#6b4128', '#8c5a39', '#4b2b1a');
    for (let i = 0; i < 3; i++) {
      const y = 14 + i * 11; rect('#3d2417', x + 2, y, w - 4, 9);
      for (let at = x + 3; at < x + w - 5;) {
        if (random() > .86) { rect('#d9b77e', at, y + 4, 5, 5); at += 7; continue; }
        const width = 2 + Math.floor(random() * 2), height = 6 + Math.floor(random() * 3);
        rect(['#b84a3e', '#d9a441', '#4f7f8c', '#e8d9b8', '#5f8a55', '#7a5a86'][Math.floor(random() * 6)], at, y + 9 - height, width, height); at += width;
      }
    }
  }
  function windowAt(x, evening) {
    box(x, 7, 38, 22, '#7a4c2d', '#a06a42', '#573420'); rect(evening ? '#1f2747' : '#a9d8ea', x + 2, 9, 34, 18);
    if (evening) {
      rect('#f6e3a1', x + 27, 11, 4, 4);
      for (const [dx, dy, w] of [[3, 10, 6], [10, 6, 5], [16, 12, 7], [24, 9, 5], [30, 13, 6]]) { rect('#121833', x + dx, 7 + dy, w, 20 - dy); rect('#ffd67a', x + dx + 1, 9 + dy, 1, 1); rect('#ffd67a', x + dx + 3, 11 + dy, 1, 1); }
    } else { rect('#ffffff', x + 6, 13, 10, 3); rect('#ffffff', x + 9, 11, 5, 2); rect('#ffffff', x + 24, 16, 8, 2); rect('#8dbb77', x + 2, 23, 34, 4); }
    rect('#7a4c2d', x + 18, 9, 2, 18);
    for (const dx of [-2, 35]) { rect('#c9553f', x + dx, 6, 5, 24); rect('#a33f2d', x + dx + 3, 6, 1, 24); }
  }
  // 움직이지 않는 방과 가구. 조명이 바뀔 때만 다시 그린다.
  function background(evening) {
    const random = seeded(11); rect('#2a1a12', 0, 0, room.width, room.height);
    for (let y = 36; y < 202; y += 8) for (let x = 8 - Math.floor(random() * 40); x < 288; x += 46) {
      const left = Math.max(8, x), right = Math.min(288, x + 46), h = Math.min(8, 202 - y); if (right <= left) continue;
      rect(['#a9713f', '#b27a46', '#a26a3a', '#ad7542'][Math.floor(random() * 4)], left, y, right - left, h);
      if (y < 195) rect('#8a5730', left, y + 7, right - left, 1);
      if (right < 288) rect('#8a5730', right - 1, y, 1, h);
      if (random() > .6) rect('#96623a', left + 6, y + 3, 9, 1);
    }
    rect('#4b7187', 298, 36, 134, 110); for (let y = 38; y < 146; y += 4) for (let x = 300 + y % 8; x < 432; x += 8) rect('#54809a', x, y, 1, 1);
    for (let y = 146; y < 202; y += 8) for (let x = 298; x < 432; x += 8) rect(((x - 298) / 8 + (y - 146) / 8) % 2 ? '#e9dcc4' : '#8b5e45', x, y, Math.min(8, 432 - x), 8);
    rect('#6b4128', 298, 144, 134, 2);
    for (const [x, w] of [[8, 280], [298, 134]]) {
      rect('#ecd4a8', x, 6, w, 22); for (let i = x + 4; i < x + w; i += 8) rect('#e4c896', i, 6, Math.min(3, x + w - i), 22);
      rect('#7a4c2d', x, 28, w, 8); rect('#a06a42', x, 28, w, 1); rect('#573420', x, 35, w, 1); rect('#00000022', x, 36, w, 3);
    }
    rect('#4b2b1a', 288, 6, 10, 196); rect('#6b4128', 290, 6, 6, 196);
    for (let y = 98; y < 134; y += 8) rect('#ad7542', 288, y, 10, Math.min(8, 134 - y));
    rect('#4b2b1a', 288, 96, 10, 2); rect('#4b2b1a', 288, 134, 10, 2);
    shelf(12, 42); shelf(58, 30); for (const x of [104, 168, 346]) windowAt(x, evening);
    box(216, 8, 44, 22, '#5a7a5c', '#6f9471', '#45604a'); rect('#7a4c2d', 214, 30, 48, 2);
    for (const [y, w] of [[12, 16], [16, 24], [20, 12]]) rect('#f2ecd8', 220, y, w, 1);
    rect('#f6c95c', 248, 12, 7, 6); rect('#ec8f7a', 246, 21, 7, 6);
    blob('#3b2417', 154, 16, 7, 7); blob('#fff6e0', 154, 16, 5, 5); rect('#3b2417', 154, 12, 1, 5); rect('#3b2417', 154, 16, 4, 1);
    box(308, 10, 16, 14, '#d9a441', '#f0c264', '#8a6420'); rect('#58804f', 310, 17, 12, 5); rect('#a9d8ea', 310, 12, 12, 5);
    box(402, 9, 20, 16, '#6b4128', '#8c5a39', '#4b2b1a'); rect('#efe2c4', 404, 11, 16, 12); rect('#b84a3e', 408, 14, 8, 6);
    blob('#7f3b31', 146, 102, 40, 19); blob('#b05a45', 146, 102, 37, 16); blob('#d9a56b', 146, 102, 28, 11); blob('#b05a45', 146, 102, 25, 9);
    rect('#00000022', 340, 100, 50, 24); box(346, 92, 38, 20, '#8c5a39', '#b37a4f', '#573420');
    rect('#fff6e0', 354, 97, 6, 5); rect('#7a4a2f', 355, 98, 4, 2); rect('#5f8a55', 368, 98, 9, 6); rect('#e8d9b8', 369, 99, 7, 4);
    const red = ['#b8503c', '#d66e55', '#8c3829'], green = ['#58804f', '#78a56b', '#3f6039'];
    rect('#00000022', 330, 71, 68, 4); box(330, 50, 68, 12, ...red); box(334, 60, 60, 9, '#cf6550', '#e58670', '#9c4131'); rect('#9c4131', 364, 60, 1, 9); box(328, 55, 6, 16, ...red); box(394, 55, 6, 16, ...red);
    for (const x of [318, 412]) { rect('#00000022', x - 10, 110, 20, 4); box(x - 9, 89, 18, 12, ...green); box(x - 7, 100, 14, 9, '#6b9860', '#8dbd80', '#456b3e'); box(x - 11, 96, 4, 14, ...green); box(x + 7, 96, 4, 14, ...green); }
    box(302, 150, 58, 17, '#c89562', '#e3b680', '#7a4c2d'); box(302, 167, 58, 9, '#8c5a39', '#a8714a', '#573420'); rect('#573420', 321, 168, 1, 8); rect('#573420', 340, 168, 1, 8);
    box(307, 141, 12, 14, '#39404f', '#59627a', '#232833'); rect('#d9553f', 310, 144, 2, 2); rect('#fff6e0', 311, 150, 4, 4);
    rect('#fff6e0', 328, 152, 4, 4); rect('#b8503c', 336, 152, 4, 4); rect('#4f7f8c', 344, 152, 4, 4);
    box(404, 146, 22, 34, '#e4e0d4', '#fffdf4', '#b3ad9c'); rect('#b3ad9c', 404, 158, 22, 1); rect('#8b8676', 407, 151, 2, 5); rect('#8b8676', 407, 162, 2, 8); rect('#d9553f', 415, 150, 3, 3); rect('#f6c95c', 419, 153, 3, 3);
    box(376, 152, 12, 20, '#dfeaf0', '#ffffff', '#9fb3bf'); blob('#7fc0dc', 382, 148, 5, 6);
    for (const point of plants) plant(...point);
  }
  function chair(e) { const [x, y] = e.desk; box(x - 9, y - 18, 18, 16, { leader: '#7f3b31', researcher: '#58804f', developer: '#b8703a', tester: '#a14c5c', reviewer: '#55608f' }[e.id], '#ffffff55', '#00000044'); }
  function desk(e, evening, t) {
    const [x, y] = e.desk, working = e.status === 'running';
    rect('#00000033', x - 29, y + 13, 60, 4); box(x - 29, y - 3, 58, 8, '#c08a55', '#dcaa74', '#9a6638'); box(x - 29, y + 5, 58, 10, '#8c5a39', '#a06a42', '#573420'); rect('#573420', x + 13, y + 6, 1, 9); rect('#e3b680', x + 20, y + 9, 4, 1);
    box(x + 9, y - 15, 18, 12, '#2d2622', '#4a403a', '#1b1613'); rect(working ? '#9fe0f0' : e.status === 'failed' ? '#f07a62' : '#4d5a5e', x + 11, y - 13, 14, 8); rect('#2d2622', x + 16, y - 3, 4, 2);
    if (working) for (let i = 0; i < 3; i++) rect('#2f6a7c', x + 12, y - 12 + i * 2, 3 + ((reduced.matches ? 0 : Math.floor(t / 170)) * 5 + i * 4) % 9, 1);
    rect('#4b2b1a', x - 25, y - 4, 5, 2); rect('#4b2b1a', x - 23, y - 11, 1, 8); rect(evening || working ? '#ffd977' : '#d9a441', x - 27, y - 14, 9, 4);
    const items = {
      researcher: [['#b84a3e', -15, -3, 8, 2], ['#4f7f8c', -14, -5, 7, 2], ['#d9a441', -15, -7, 8, 2]],
      tester: [['#e9dcc4', -15, -6, 7, 5], ['#d9553f', -14, -5, 2, 2], ['#5f8a55', -11, -5, 2, 2]],
      reviewer: [['#fffdf4', -15, -3, 9, 5], ['#b84a3e', -14, -1, 5, 1]], developer: [['#fff6e0', -14, -5, 5, 5], ['#c06a43', -13, -4, 3, 2]],
      leader: [['#fffdf4', -15, -2, 9, 4], ['#d9a441', -12, -8, 3, 5]],
    }[e.id];
    for (const [color, dx, dy, w, h] of items) rect(color, x + dx, y + dy, w, h);
  }
  // 동물 한 장(26×30). pose: 0 서기, 1 숨쉬기, 2 눈 감기. 한 번 그린 그림을 다시 쓴다.
  const sprites = new Map();
  function sprite(animal, pose) {
    const key = animal + pose; if (sprites.has(key)) return sprites.get(key);
    const layer = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return [c, c.getContext('2d')]; };
    const [raw, r2d] = layer(24, 28), r = (color, x, y, w, h) => { r2d.fillStyle = color; r2d.fillRect(x, y, w, h); }, b = pose === 1 ? 1 : 0;
    const [main, light, dark] = { deer: ['#b8773f', '#f3dfc0', '#7a4a24'], owl: ['#8b6b50', '#ead9bd', '#5a4231'], squirrel: ['#cc6a30', '#fbe6cc', '#93431a'], rabbit: ['#f4efe8', '#ffffff', '#e7a9ae'], cat: ['#646b7c', '#e6e8ee', '#3f4553'] }[animal];
    if (animal === 'squirrel') { r(main, 17, 11, 4, 12); r(main, 18, 8, 4, 6); r(light, 19, 10, 2, 5); r(main, 6, 2 + b, 2, 4); r(main, 16, 2 + b, 2, 4); }
    if (animal === 'cat') { r(main, 17, 16, 2, 7); r(main, 18, 13, 2, 5); for (const x of [5, 16]) { r(main, x, 3 + b, 3, 4); r(dark, x + 1, 5 + b, 1, 2); } }
    if (animal === 'deer') { for (const [x, tip, fork] of [[6, 4, 5], [17, 19, 18]]) { r(dark, x, 1 + b, 1, 4); r(dark, tip, 1 + b, 1, 2); r(dark, fork, 2 + b, 1, 1); } r(main, 3, 7 + b, 3, 2); r(main, 18, 7 + b, 3, 2); }
    if (animal === 'rabbit') for (const x of [7, 14]) { r(main, x, b, 3, 7); r(dark, x + 1, 1 + b, 1, 5); }
    if (animal === 'owl') { r(dark, 5, 3 + b, 3, 3); r(dark, 16, 3 + b, 3, 3); }
    r(main, 7, 16, 10, 9); r(light, 9, 18, 6, 6); r(dark, 8, 25, 3, 2); r(dark, 13, 25, 3, 2); r(main, 5, 6 + b, 14, 10); r(main, 6, 5 + b, 12, 12);
    if (animal === 'owl') { r(light, 6, 8 + b, 5, 6); r(light, 13, 8 + b, 5, 6); r('#e7a02f', 11, 12 + b, 2, 3); r(dark, 5, 17, 2, 6); r(dark, 17, 17, 2, 6); }
    else { r(light, 9, 12 + b, 6, 4); r(animal === 'rabbit' ? dark : '#3a2a22', 11, 12 + b, 2, 1); }
    for (const x of [8, 14]) if (pose === 2) r('#2a201b', x, 11 + b, 2, 1); else { r('#2a201b', x, 9 + b, 2, 3); r('#ffffff', x, 9 + b, 1, 1); }
    if (animal === 'deer') { r(light, 8, 17, 1, 1); r(light, 15, 19, 1, 1); }
    const [shade, s2d] = layer(24, 28); s2d.drawImage(raw, 0, 0); s2d.globalCompositeOperation = 'source-in'; s2d.fillStyle = '#2a201b'; s2d.fillRect(0, 0, 24, 28);
    const [out, o2d] = layer(26, 30); for (const [x, y] of [[0, 1], [2, 1], [1, 0], [1, 2]]) o2d.drawImage(shade, x, y); o2d.drawImage(raw, 1, 1);
    sprites.set(key, out); return out;
  }
  function animal(e, [x, y], walking, seated, t) {
    const still = reduced.matches, step = still ? 0 : Math.floor(t / (walking || e.status === 'running' ? 190 : 620) + x) % 2, blink = !still && (t + x * 97) % 3700 < 130;
    if (!seated) rect('#00000033', x - 8, y - 1, 16, 2);
    g.drawImage(sprite(e.animal, blink ? 2 : step), Math.round(x - 13), Math.round(y - 28 + (seated ? 6 : 0) - (walking && step ? 2 : 0)));
  }
  function fit() {
    scale = Math.max(1, Math.floor(Math.min(host.clientWidth / room.width, host.clientHeight / room.height)));
    host.dataset.small = String(scale < 2);
    world.style.width = `${room.width * scale}px`; world.style.height = `${room.height * scale}px`;
    canvas.style.width = `${room.width * scale}px`; canvas.style.height = `${room.height * scale}px`;
  }
  let still, stillLight;
  function draw(t) {
    if (document.hidden) { frame = undefined; return; }
    const dt = Math.min(t - last || 0, 60); last = t; fit();
    const light = officeState({ projects: [] }, now()).light, evening = light === 'evening'; view.light = light; host.dataset.light = light;
    if (stillLight !== light) { background(evening); still = document.createElement('canvas'); still.width = room.width; still.height = room.height; still.getContext('2d').drawImage(canvas, 0, 0); stillLight = light; }
    else g.drawImage(still, 0, 0);
    const layers = [];
    for (const e of view.employees) {
      const p = positions.get(e.id), seat = seatOf(e.desk);
      if (reduced.matches) { p.point = [...e.target]; p.path = []; }
      let distance = dt * .065;
      while (distance > 0 && p.path.length) {
        const next = p.path[0], dx = next[0] - p.point[0], dy = next[1] - p.point[1], d = Math.hypot(dx, dy);
        if (d <= distance) { p.point = next; p.path.shift(); distance -= d; }
        else { p.point = [p.point[0] + dx / d * distance, p.point[1] + dy / d * distance]; distance = 0; }
      }
      const seated = !p.path.length && p.point.join() === seat.join();
      layers.push([e.desk[1] - 9, () => chair(e)], [p.point[1], () => animal(e, p.point, p.path.length > 0, seated, t)], [e.desk[1] + 15, () => desk(e, evening, t)]);
      // 앉은 직원의 이름표는 책상 아래에 둔다. 누르는 자리는 동물까지 덮는다.
      const button = actors.get(e.id), y = seated ? e.desk[1] + 17 : p.point[1];
      button.style.left = `${Math.round(p.point[0]) * scale}px`; button.style.top = `${Math.round(y) * scale}px`; button.style.setProperty('--hit', `${(seated ? 50 : 30) * scale}px`);
    }
    for (const [, paint] of layers.sort((a, b) => a[0] - b[0])) paint();
    if (evening) { rect('#1d174542', 8, 6, 424, 196); g.globalCompositeOperation = 'lighter'; for (const e of staff) { blob('#22150a', e.desk[0] - 20, e.desk[1] - 6, 26, 18); blob('#1e1206', e.desk[0] - 21, e.desk[1] - 8, 14, 10); } g.globalCompositeOperation = 'source-over'; }
    frame = requestAnimationFrame(draw);
  }
  function update(next, selected) {
    view = officeState(next, now());
    for (const e of view.employees) {
      let p = positions.get(e.id);
      if (!p) { p = { point: [...e.target], target: e.target, path: [] }; positions.set(e.id, p); }
      if (p.target.join() !== e.target.join()) { p.path = findPath(p.point, e.target); p.target = e.target; }
      const button = actors.get(e.id);
      button.textContent = `${e.symbol} ${e.name}`;
      // 맵이 작을 때는 이름표가 겹치지 않게 상태 글자를 숨긴다. 글자는 맵 아래 직원 단추에 늘 보인다.
      if (['running', 'waiting', 'failed'].includes(e.status)) { const label = document.createElement('span'); label.textContent = ` · ${e.label}`; button.append(label); } button.style.setProperty('--state-color', e.color);
      button.setAttribute('aria-label', `${e.name} · ${e.role} · ${e.label} · ${e.task}`); button.setAttribute('aria-pressed', String(selected === e.id));
    }
    if (!document.hidden && frame === undefined) { last = 0; frame = requestAnimationFrame(draw); }
    return view;
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelAnimationFrame(frame); frame = undefined; } else { last = 0; frame = requestAnimationFrame(draw); } });
  new ResizeObserver(fit).observe(host);
  update({ projects: [] }, 'leader');
  return { update };
}
