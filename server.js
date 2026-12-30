'use strict';
/* =====================================================================
   丧尸围城 · 冲出重围 —— 权威联机服务器（零第三方依赖）
   启动：node server.js        （默认监听 0.0.0.0:3001，可用 PORT / HOST 覆盖）
   本地测试：HOST=127.0.0.1 node server.js
   前端：同目录 丧尸围城_V1.html 可直接由本服务托管，也可部署到 GitHub Pages
   后连接本服务的 ws(s)://host:port
   ===================================================================== */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';
const TICK = 0.05;              // 20Hz 权威逻辑与快照广播
const ROOM_MAX = 4;
const ROOM_IDLE = 90 * 1000;    // 空房间 90 秒后回收
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/* ---------------- config（与前端保持一致） ---------------- */
const TAU = Math.PI * 2, PI = Math.PI;
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => b === undefined ? Math.random() * a : a + Math.random() * (b - a);
const angDiff = (a, b) => { let d = (b - a) % TAU; if (d > PI) d -= TAU; if (d < -PI) d += TAU; return d; };

const CFG = {
  arenaR: 10, playerR: 0.34, eye: 1.62,
  walkSpeed: 4.4, sprintSpeed: 6.3, adsSpeed: 2.9,
  maxHp: 100, headMult: 3.0, bulletRange: 90, waveHeal: 20
};
const WEAPONS = {
  p9:   { id: 'p9',   name: 'JM-9 制式手枪',   slot: 'side',    cost: 0,    dmg: 25, interval: 0.22,  mag: 12, reserve: 72,  reload: 1.25, spread: 0.0065, recoil: 0.016 },
  p45:  { id: 'p45',  name: 'M-45 重型手枪',   slot: 'side',    cost: 900,  dmg: 42, interval: 0.20,  mag: 10, reserve: 80,  reload: 1.30, spread: 0.0055, recoil: 0.022 },
  de50: { id: 'de50', name: '沙漠之鹰 .50',    slot: 'side',    cost: 2600, dmg: 78, interval: 0.34,  mag: 7,  reserve: 70,  reload: 1.55, spread: 0.0040, recoil: 0.036 },
  smg9: { id: 'smg9', name: 'KM-9 冲锋枪',     slot: 'primary', cost: 1400, dmg: 26, interval: 0.068, mag: 32, reserve: 180, reload: 1.55, spread: 0.0090, recoil: 0.010 },
  ar7:  { id: 'ar7',  name: 'KM-7 突击步枪',   slot: 'primary', cost: 2400, dmg: 38, interval: 0.098, mag: 30, reserve: 210, reload: 1.85, spread: 0.0055, recoil: 0.012 },
  m4a1: { id: 'm4a1', name: 'M4-A1 战斗步枪', slot: 'primary', cost: 4800, dmg: 54, interval: 0.090, mag: 30, reserve: 240, reload: 1.90, spread: 0.0042, recoil: 0.014 },
  m249: { id: 'm249', name: 'M249 轻机枪',    slot: 'primary', cost: 7200, dmg: 48, interval: 0.072, mag: 75, reserve: 360, reload: 3.60, spread: 0.0080, recoil: 0.013 }
};
const MAG_TYPES = {
  std:   { cap: 1.00, reload: 1.00, cost: 0 },
  small: { cap: 0.65, reload: 0.55, cost: 300 },
  big:   { cap: 1.60, reload: 1.45, cost: 450 }
};
const SCOPES = { 0: { cost: 0 }, 1: { cost: 600, spread: 0.22 } };
const ZONE = { x: 0, z: -4.6, r: 1.0 };
const ZONE_HEAL_COST = 1000, ZONE_HEAL_AMT = 20;
const ZONE_UPG_MAX = 10, ZONE_UPG_STEP = 7;
const REVIVE_COST = 6000, DEBT_REPAY_RATE = 0.95;
const SHIRTS = [[0.17,0.20,0.24],[0.26,0.13,0.11],[0.21,0.21,0.16],[0.12,0.13,0.17],[0.15,0.22,0.19],[0.27,0.24,0.19]];
const SKINS  = [[0.36,0.46,0.35],[0.31,0.42,0.37],[0.40,0.48,0.34],[0.30,0.38,0.33]];
const PANTS  = [[0.06,0.07,0.09],[0.09,0.08,0.08],[0.05,0.06,0.08]];
const COLORS = ['#e8a24a', '#5ec8d8', '#d97676', '#a5d16e'];

function ammoUnit(id) { const d = WEAPONS[id]; return Math.max(1, Math.ceil(1.5 + d.dmg / 25 + d.cost / 4000)); }
function wMods(p, id) { return p.inventory.mods[id] || (p.inventory.mods[id] = { scope: 0, mag: 'std' }); }
function wUnlocks(p, id) { return p.inventory.unlocks[id] || (p.inventory.unlocks[id] = { scope1: false, magSmall: false, magBig: false }); }
function wCap(p, id) { return Math.max(1, Math.round(WEAPONS[id].mag * MAG_TYPES[wMods(p, id).mag].cap)); }
function wReserveMax(p, id) { return Math.max(1, Math.round(WEAPONS[id].reserve * MAG_TYPES[wMods(p, id).mag].cap)); }
function wReload(p, id) { return WEAPONS[id].reload * MAG_TYPES[wMods(p, id).mag].reload; }
function heldId(p) { return p.inventory.active === 'primary' && p.inventory.primary ? p.inventory.primary : p.inventory.side; }
function curDamage(p) { return WEAPONS[heldId(p)].dmg + p.upg.level * ZONE_UPG_STEP; }
function upgCost(p) { return Math.round(400 * Math.pow(1.55, p.upg.level) / 50) * 50; }
function ammoMissing(p, id) {
  const a = p.inventory.ammo[id]; if (!a) return 0;
  return Math.max(0, wCap(p, id) - a.mag) + Math.max(0, wReserveMax(p, id) - a.reserve);
}
function fullAmmoCost(p) {
  let c = 0;
  for (const id of p.inventory.owned) c += ammoMissing(p, id) * ammoUnit(id);
  return c;
}
function canAffordAmmo(p, cost) { return p.stats.score < 0 ? p.stats.temp >= cost : p.stats.temp + p.stats.score >= cost; }
function payAmmo(p, cost) {
  if (!canAffordAmmo(p, cost)) return false;
  if (p.stats.score < 0) p.stats.temp -= cost;
  else {
    const fromTemp = Math.min(p.stats.temp, cost);
    p.stats.temp -= fromTemp;
    p.stats.score -= cost - fromTemp;
  }
  return true;
}
function addScore(p, pts) {
  pts = Math.round(pts);
  if (pts <= 0) return { debtPay: 0, tempGain: 0 };
  if (p.stats.score < 0) {
    const pay = Math.floor(pts * DEBT_REPAY_RATE);
    const tempGain = pts - pay;
    p.stats.score += pay;
    p.stats.temp += tempGain;
    if (p.stats.score >= 0) {
      const rest = p.stats.temp;
      p.stats.score += rest;
      p.stats.temp = 0;
      return { debtPay: Math.min(pay, rest + pay), tempGain, cleared: true, rest };
    }
    return { debtPay: pay, tempGain };
  }
  p.stats.score += pts;
  return { debtPay: 0, tempGain: 0 };
}
function refillAllAmmo(p) {
  for (const id of p.inventory.owned) {
    p.inventory.ammo[id].mag = wCap(p, id);
    p.inventory.ammo[id].reserve = wReserveMax(p, id);
  }
}
function raySphere(ox, oy, oz, dx, dy, dz, cx, cy, cz, r) {
  const ocx = ox - cx, ocy = oy - cy, ocz = oz - cz;
  const b = ocx * dx + ocy * dy + ocz * dz;
  const c = ocx * ocx + ocy * ocy + ocz * ocz - r * r;
  const disc = b * b - c;
  if (disc < 0) return -1;
  let t = -b - Math.sqrt(disc);
  if (t < 0) t = -b + Math.sqrt(disc);
  return t > 0 ? t : -1;
}

/* ---------------- WebSocket 最小实现（RFC 6455） ---------------- */
function wsFrame(op, payload) {
  const len = payload.length;
  let head;
  if (len < 126) { head = Buffer.from([0x80 | op, len]); }
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, payload]);
}
function send(c, obj) {
  if (!c || !c.ws || c.ws.closed) return;
  try { c.ws.socket.write(wsFrame(1, Buffer.from(JSON.stringify(obj)))); } catch (e) { /* ignore */ }
}
function closeClient(c) {
  if (!c || c.ws.closed) return;
  c.ws.closed = true;
  try { c.ws.socket.write(wsFrame(8, Buffer.alloc(0))); } catch (e) {}
  try { c.ws.socket.destroy(); } catch (e) {}
}

/* ---------------- 房间与状态 ---------------- */
const clients = new Map(); // id -> client
const rooms = new Map();   // code -> room
const tokens = new Map();  // token -> id
let nextId = 1;

function makeClient(socket) {
  const id = 'u' + (nextId++);
  const c = { id, socket, ws: { socket, closed: false, buf: Buffer.alloc(0) }, token: null, name: '幸存者', color: COLORS[(nextId - 2) % COLORS.length], room: null };
  clients.set(id, c);
  return c;
}
function makePlayer(c) {
  const p = {
    id: c.id, name: c.name, color: c.color,
    x: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vz: 0,
    hp: CFG.maxHp, alive: true, inZone: false, reviveGuard: 0, hurtT: 0,
    keys: { w: false, a: false, s: false, d: false, shift: false },
    ads: false, moving: 0,
    inventory: {
      owned: ['p9'], primary: null, side: 'p9', active: 'side',
      ammo: { p9: { mag: 12, reserve: 72 } },
      mods: { p9: { scope: 0, mag: 'std' } },
      unlocks: { p9: { scope1: false, magSmall: false, magBig: false } }
    },
    upg: { level: 0 },
    stats: { shots: 0, hits: 0, kills: 0, headshots: 0, score: 0, temp: 0, deaths: 0, wave: 0 },
    gun: { id: 'p9', cool: 0, reloading: false, reloadT: 0, reloadDur: 1.25, bloom: 0, lastShot: 0 },
    dirty: true
  };
  return p;
}
function makeRoom(host) {
  let code;
  do { code = String(100000 + Math.floor(Math.random() * 900000)); } while (rooms.has(code));
  const r = {
    code, hostId: host.id, players: new Map(), started: false,
    zombies: [], nextZid: 1, spawnCursor: rand(0, TAU),
    wave: { n: 0, queue: [], total: 0, cap: 48, spawnT: 0, spawnInterval: 1, state: 'idle', timer: 0 },
    t: 0, lastActive: Date.now(), events: []
  };
  rooms.set(code, r);
  return r;
}
function emit(r, e) { r.events.push(e); if (r.events.length > 160) r.events.splice(0, r.events.length - 160); }
function roomInfo(r) {
  return {
    code: r.code, host: r.hostId, started: r.started,
    players: Array.from(r.players.values()).map(p => ({
      id: p.id, name: p.name, color: p.color, hp: Math.ceil(p.hp), alive: p.alive,
      score: p.stats.score, kills: p.stats.kills, wave: p.stats.wave
    }))
  };
}
function selfState(p) {
  return {
    t: 'self', hp: Math.ceil(p.hp), alive: p.alive, inZone: p.inZone,
    x: +p.x.toFixed(3), z: +p.z.toFixed(3),
    stats: Object.assign({}, p.stats), upg: p.upg.level,
    inventory: JSON.parse(JSON.stringify(p.inventory)),
    gun: { id: heldId(p), cap: wCap(p, heldId(p)), reserveMax: wReserveMax(p, heldId(p)),
      mag: p.inventory.ammo[heldId(p)].mag, reserve: p.inventory.ammo[heldId(p)].reserve,
      reloading: p.gun.reloading, reloadT: +p.gun.reloadT.toFixed(2), reloadDur: +p.gun.reloadDur.toFixed(2),
      scope: wMods(p, heldId(p)).scope, interval: WEAPONS[heldId(p)].interval,
      spread: WEAPONS[heldId(p)].spread, recoil: WEAPONS[heldId(p)].recoil,
      dmg: curDamage(p), upgCost: upgCost(p), ammoCost: fullAmmoCost(p) }
  };
}
function broadcast(r, obj, exceptId) {
  for (const p of r.players.values()) {
    const c = clients.get(p.id);
    if (c && p.id !== exceptId) send(c, obj);
  }
}
function flushSelf(r) {
  for (const p of r.players.values()) {
    if (p.dirty) { p.dirty = false; const c = clients.get(p.id); if (c) send(c, selfState(p)); }
  }
}

/* ---------------- 权威游戏逻辑 ---------------- */
function waveTotal(n) { return Math.round(10 + n * 3.2 + n * n); }
function waveCap(n) { return Math.min(340, 48 + n * 18); }
function activePlayers(r) { return Array.from(r.players.values()).filter(p => p.alive); }

function startWave(r, n) {
  const w = r.wave;
  w.n = n; w.queue = []; const total = waveTotal(n);
  for (let i = 0; i < total; i++) w.queue.push('walker');
  w.total = total; w.cap = waveCap(n);
  w.spawnInterval = Math.max(0.030, 0.42 * Math.pow(0.90, n - 1));
  w.state = 'banner'; w.timer = n === 1 ? 2.2 : n >= 8 ? 1.5 : 1.9; w.spawnT = 0;
  for (const p of r.players.values()) p.stats.wave = n;
  emit(r, { type: 'wave', n, endless: n >= 8 });
  r.lastActive = Date.now();
}
function spawnZombie(r, ang, radius) {
  const n = Math.max(1, r.wave.n);
  const hp = 90 + Math.min(n - 1, 3) * 3;
  const speed = 0.92 + Math.min(0.34, (n - 1) * 0.028) + rand(-0.07, 0.09);
  if (ang === undefined) { r.spawnCursor += 2.399963; ang = r.spawnCursor + rand(-0.45, 0.45); }
  const rMin = Math.max(11.7, 14.8 - n * 0.28);
  const rMax = Math.max(rMin + 2.2, 19.5 - n * 0.5);
  const rr = radius === undefined ? rand(rMin, rMax) : radius;
  const x = Math.cos(ang) * rr, z = Math.sin(ang) * rr;
  const z0 = {
    id: r.nextZid++, x, z, yaw: Math.atan2(-x, -z),
    hp, maxHp: hp, speed, scale: rand(0.94, 1.08), dmg: 9, score: 100,
    atkRange: 1.2, atkCd: 1.0, windup: 0.38,
    yOff: -1.95, state: 'rise', riseT: 0, riseDur: clamp(0.95 - (n - 1) * 0.025, 0.55, 0.95),
    walkPhase: rand(0, TAU), atkPhase: 'idle', atkT: 0,
    hitFlash: 0, flinch: 0, kbX: 0, kbZ: 0, headless: false,
    dead: false, deadT: 0, fall: -1.0,
    shirt: (Math.random() * SHIRTS.length) | 0, skin: (Math.random() * SKINS.length) | 0, pants: (Math.random() * PANTS.length) | 0
  };
  r.zombies.push(z0);
  return z0;
}
function aliveCount(r) { let n = 0; for (const z of r.zombies) if (!z.dead) n++; return n; }

function updateWaves(r, dt) {
  const w = r.wave;
  const frozenZone = activePlayers(r).some(p => p.inZone);   // 安全区尸群静止：暂停刷怪与波次推进
  if (w.state === 'banner') {
    if (frozenZone) return;
    w.timer -= dt;
    if (w.timer <= 0) { w.state = 'active'; w.spawnT = 0.15; }
  } else if (w.state === 'active') {
    if (frozenZone) return;
    w.spawnT -= dt;
    let guard = 0;
    while (w.queue.length && w.spawnT <= 0 && aliveCount(r) < w.cap && guard++ < 10) {
      w.queue.pop();
      spawnZombie(r);
      w.spawnT += w.spawnInterval * rand(0.8, 1.2);
    }
    if (w.spawnT < -0.4) w.spawnT = 0;
    if (!w.queue.length && aliveCount(r) === 0) {
      w.state = 'clear'; w.timer = 2.6;
      const bonus = w.n * 60;
      for (const p of r.players.values()) {
        const bg = addScore(p, bonus);
        const healed = Math.min(CFG.waveHeal, p.maxHp - p.hp);
        p.hp += healed;
        refillAllAmmo(p);
        p.dirty = true;
        emit(r, { type: 'clear', pid: p.id, n: w.n, bonus, debtPay: bg.debtPay, tempGain: bg.tempGain, healed: Math.round(healed) });
      }
    }
  } else if (w.state === 'clear') {
    w.timer -= dt;
    if (w.timer <= 0) startWave(r, w.n + 1);
  }
}

function updatePlayers(r, dt) {
  const now = Date.now() / 1000;
  for (const p of r.players.values()) {
    if (p.gun.cool > 0) p.gun.cool = Math.max(0, p.gun.cool - dt);
    if (p.gun.reloading) {
      p.gun.reloadT -= dt;
      if (p.gun.reloadT <= 0) {
        p.gun.reloading = false; p.gun.reloadT = 0;
        const id = heldId(p), a = p.inventory.ammo[id];
        const need = wCap(p, id) - a.mag;
        const take = Math.min(need, a.reserve);
        a.mag += take; a.reserve -= take;
        p.dirty = true;
      }
    }
    if (p.reviveGuard > 0) p.reviveGuard = Math.max(0, p.reviveGuard - dt);
    if (p.hurtT > 0) p.hurtT = Math.max(0, p.hurtT - dt * 1.3);

    if (!p.alive) { p.vx = 0; p.vz = 0; p.inZone = false; continue; }
    const fwdX = -Math.sin(p.yaw), fwdZ = -Math.cos(p.yaw);
    const rgtX = Math.cos(p.yaw), rgtZ = -Math.sin(p.yaw);
    let mx = 0, mz = 0;
    if (p.keys.w) { mx += fwdX; mz += fwdZ; }
    if (p.keys.s) { mx -= fwdX; mz -= fwdZ; }
    if (p.keys.d) { mx += rgtX; mz += rgtZ; }
    if (p.keys.a) { mx -= rgtX; mz -= rgtZ; }
    const ml = Math.hypot(mx, mz);
    if (ml > 1) { mx /= ml; mz /= ml; }
    const sprint = p.keys.shift && ml > 0.3 && !p.ads;
    const speed = p.ads ? CFG.adsSpeed : (sprint ? CFG.sprintSpeed : CFG.walkSpeed);
    const k = 1 - Math.exp(-dt * 11);
    p.vx = lerp(p.vx, mx * speed, k); p.vz = lerp(p.vz, mz * speed, k);
    p.moving = lerp(p.moving, ml > 0.1 ? 1 : 0, 1 - Math.exp(-dt * 10));
    let nx = p.x + p.vx * dt, nz = p.z + p.vz * dt;
    const rr = Math.hypot(nx, nz), lim = CFG.arenaR - CFG.playerR;
    if (rr > lim) {
      nx *= lim / rr; nz *= lim / rr;
      const ox = nx / lim, oz = nz / lim, vout = p.vx * ox + p.vz * oz;
      if (vout > 0) { p.vx -= ox * vout; p.vz -= oz * vout; }
    }
    p.x = nx; p.z = nz;
    const inZone = Math.hypot(nx - ZONE.x, nz - ZONE.z) < ZONE.r;
    if (inZone !== p.inZone) { p.inZone = inZone; p.dirty = true; }
  }
}

function damagePlayer(r, p, amount, src) {
  if (!p.alive || p.inZone || p.reviveGuard > 0) return;
  p.hp -= amount;
  p.hurtT = 1;
  p.dirty = true;
  emit(r, { type: 'hurt', pid: p.id, amount, srcX: src ? +src.x.toFixed(2) : 0, srcZ: src ? +src.z.toFixed(2) : 0 });
  if (p.hp <= 0) {
    p.hp = 0; p.alive = false; p.vx = 0; p.vz = 0; p.inZone = false;
    p.stats.deaths++;
    emit(r, { type: 'die', pid: p.id, score: p.stats.score });
  }
}

function updateZombies(r, dt) {
  const ps = activePlayers(r);
  const zs = r.zombies;
  // 有存活玩家在安全区内：尸群全部停止行动（不移动、不攻击、不钻出），只继续处理尸体消退
  const frozenZone = ps.some(p => p.inZone);
  if (frozenZone) {
    for (let i = zs.length - 1; i >= 0; i--) {
      const z = zs[i];
      z.hitFlash *= Math.exp(-dt * 10);
      if (z.flinch > 0) z.flinch -= dt;
      if (z.dead) { z.deadT += dt; if (z.deadT > 2.9) zs.splice(i, 1); }
    }
    return;
  }
  for (let i = zs.length - 1; i >= 0; i--) {
    const z = zs[i];
    z.hitFlash *= Math.exp(-dt * 10);
    if (z.dead) { z.deadT += dt; if (z.deadT > 2.9) zs.splice(i, 1); continue; }
    // 选最近且不在安全区的活玩家
    let target = null, bestD = Infinity;
    for (const p of ps) {
      if (p.inZone) continue;
      const d = Math.hypot(p.x - z.x, p.z - z.z);
      if (d < bestD) { bestD = d; target = p; }
    }
    const px = target ? target.x : 0, pz = target ? target.z : 0;
    const dx = px - z.x, dz = pz - z.z, dist = Math.hypot(dx, dz) || 0.0001;

    if (z.state === 'rise') {
      z.riseT += dt;
      const pp = clamp(z.riseT / z.riseDur, 0, 1);
      z.yOff = -1.95 * (1 - (1 - Math.pow(1 - pp, 3)));
      if (z.riseT >= z.riseDur) { z.state = 'chase'; z.yOff = 0; z.riseT = 0; }
      z.yaw += angDiff(z.yaw, Math.atan2(dx, dz)) * Math.min(1, dt * 5);
      continue;
    }
    z.yaw += angDiff(z.yaw, Math.atan2(dx, dz)) * Math.min(1, dt * 7);
    if (z.flinch > 0) {
      z.flinch -= dt;
      z.x += z.kbX * dt; z.z += z.kbZ * dt;
      const kd = Math.exp(-dt * 9); z.kbX *= kd; z.kbZ *= kd;
      z.hitFlash = Math.max(z.hitFlash, 0.3);
      continue;
    }
    if (z.atkPhase === 'windup') {
      z.atkT += dt;
      if (z.atkT >= z.windup) {
        z.atkPhase = 'recover'; z.atkT = 0;
        if (target && !target.inZone && dist < z.atkRange * 1.4) damagePlayer(r, target, z.dmg, z);
      }
      continue;
    }
    if (z.atkPhase === 'recover') {
      z.atkT += dt;
      if (z.atkT >= 0.42) {
        z.atkT = 0;
        if (target && !target.inZone && dist < z.atkRange * 1.05) z.atkPhase = 'windup';
        else z.atkPhase = 'idle';
      }
      continue;
    }
    if (target && !target.inZone && dist < z.atkRange) { z.atkPhase = 'windup'; z.atkT = 0; continue; }
    const sp = z.speed * (target ? 1 : 0);
    z.x += Math.sin(z.yaw) * sp * dt;
    z.z += Math.cos(z.yaw) * sp * dt;
    z.walkPhase += dt * sp * 3.0;
  }
  // 分离 / 玩家排斥 / 安全区排斥
  const n = zs.length;
  for (let i = 0; i < n; i++) {
    const a = zs[i]; if (a.dead) continue;
    for (let j = i + 1; j < n; j++) {
      const b = zs[j]; if (b.dead) continue;
      const ddx = b.x - a.x; if (ddx > 1.0 || ddx < -1.0) continue;
      const ddz = b.z - a.z; if (ddz > 1.0 || ddz < -1.0) continue;
      const dd2 = ddx * ddx + ddz * ddz, minD = 0.34 * (a.scale + b.scale);
      if (dd2 < minD * minD && dd2 > 1e-8) {
        const dd = Math.sqrt(dd2), push = (minD - dd) * 0.5;
        const nx2 = ddx / dd, nz2 = ddz / dd;
        a.x -= nx2 * push; a.z -= nz2 * push;
        b.x += nx2 * push; b.z += nz2 * push;
      }
    }
    for (const p of ps) {
      const ddx = a.x - p.x, ddz = a.z - p.z, dd = Math.hypot(ddx, ddz);
      const minP = 0.50 + 0.30 * a.scale;
      if (dd < minP && dd > 0.0001) { a.x = p.x + ddx / dd * minP; a.z = p.z + ddz / dd * minP; }
    }
    const ddx = a.x - ZONE.x, ddz = a.z - ZONE.z, dd = Math.hypot(ddx, ddz);
    const minZ = ZONE.r + 0.42;
    if (dd < minZ) {
      if (dd < 0.001) { a.x = ZONE.x + minZ; a.z = ZONE.z; }
      else { a.x = ZONE.x + ddx / dd * minZ; a.z = ZONE.z + ddz / dd * minZ; }
    }
  }
}

/* ---------------- 玩家动作 ---------------- */
function doShoot(r, p, msg) {
  const now = Date.now() / 1000;
  if (!p.alive || !r.started || p.inZone) return;
  const id = heldId(p), w = WEAPONS[id];
  if (p.gun.reloading || now - p.gun.lastShot < w.interval * 0.85) return;
  const a = p.inventory.ammo[id];
  if (a.mag <= 0) return;
  a.mag--;
  p.gun.lastShot = now;
  p.gun.cool = w.interval;
  p.stats.shots++;
  p.dirty = true;

  // 服务端以玩家上报的朝向为准（clamp 防异常）
  p.yaw = clamp(Number(msg.yaw) || 0, -1000, 1000);
  p.pitch = clamp(Number(msg.pitch) || 0, -1.5, 1.5);
  const ads = !!msg.ads, spread = (w.spread + 0.011 * p.moving) * (ads ? 0.35 : 1);
  const yaw = p.yaw, pitch = p.pitch;
  const cp = Math.cos(pitch), sp = Math.sin(pitch), cy = Math.cos(yaw), sy = Math.sin(yaw);
  const fx = -sy * cp, fy = sp, fz = -cy * cp;
  const rx = cy, ry = 0, rz = -sy;
  const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;
  const ax = (Math.random() + Math.random() - 1) * spread;
  const ay = (Math.random() + Math.random() - 1) * spread;
  let dx = fx + rx * ax + ux * ay, dy = fy + uy * ay, dz = fz + rz * ax + uz * ay;
  const dl = Math.hypot(dx, dy, dz); dx /= dl; dy /= dl; dz /= dl;
  const ox = p.x, oy = CFG.eye, oz = p.z;

  let bestT = CFG.bulletRange, bestZ = null, bestHead = false;
  for (const z of r.zombies) {
    if (z.dead) continue;
    const s = z.scale, y0 = z.yOff;
    const hx = z.x + Math.sin(z.yaw) * 0.05 * s, hy = 1.60 * s + y0, hz = z.z + Math.cos(z.yaw) * 0.05 * s;
    const th = raySphere(ox, oy, oz, dx, dy, dz, hx, hy, hz, 0.20 * s);
    if (th > 0 && th < bestT) { bestT = th; bestZ = z; bestHead = true; }
    const tc = raySphere(ox, oy, oz, dx, dy, dz, z.x, 1.26 * s + y0, z.z, 0.31 * s);
    if (tc > 0 && tc < bestT) { bestT = tc; bestZ = z; bestHead = false; }
    const tp = raySphere(ox, oy, oz, dx, dy, dz, z.x, 0.90 * s + y0, z.z, 0.28 * s);
    if (tp > 0 && tp < bestT) { bestT = tp; bestZ = z; bestHead = false; }
    const tl = raySphere(ox, oy, oz, dx, dy, dz, z.x, 0.48 * s + y0, z.z, 0.26 * s);
    if (tl > 0 && tl < bestT) { bestT = tl; bestZ = z; bestHead = false; }
  }
  const hitX = ox + dx * bestT, hitY = oy + dy * bestT, hitZ = oz + dz * bestT;
  emit(r, { type: 'shot', pid: p.id, x: +ox.toFixed(2), y: +oy.toFixed(2), z: +oz.toFixed(2),
    dx: +dx.toFixed(4), dy: +dy.toFixed(4), dz: +dz.toFixed(4),
    hx: +hitX.toFixed(2), hy: +hitY.toFixed(2), hz: +hitZ.toFixed(2), gun: id });

  if (bestZ) {
    p.stats.hits++;
    const z2 = bestZ;
    const dmg = Math.round(curDamage(p) * (bestHead ? CFG.headMult : 1));
    z2.hp -= dmg; z2.hitFlash = 1;
    let killed = false, gain = null, pts = 0;
    if (z2.hp <= 0) {
      killed = true; z2.dead = true; z2.state = 'dead'; z2.deadT = 0; z2.hp = 0;
      z2.fall = -rand(0.95, 1.15);
      if (bestHead) z2.headless = true;
      p.stats.kills++;
      if (bestHead) p.stats.headshots++;
      pts = Math.round(z2.score * (bestHead ? 1.5 : 1) * (1 + 0.1 * Math.min(10, r.wave.n)));
      gain = addScore(p, pts);
      p.dirty = true;
    } else {
      z2.flinch = bestHead ? 0.34 : 0.22;
      const kb = bestHead ? 3.4 : 2.2;
      z2.kbX = dx * kb; z2.kbZ = dz * kb;
      z2.atkPhase = 'idle'; z2.atkT = 0;
    }
    emit(r, { type: 'hit', by: p.id, zid: z2.id, head: bestHead, dmg, killed, pts,
      debtPay: gain ? gain.debtPay : 0, tempGain: gain ? gain.tempGain : 0,
      cleared: gain && gain.cleared ? gain.rest : 0,
      x: +hitX.toFixed(2), y: +hitY.toFixed(2), z: +hitZ.toFixed(2),
      dx: +dx.toFixed(3), dz: +dz.toFixed(3) });
  }
}

function doAction(r, p, m) {
  const a = m.a, id = heldId(p);
  let ok = false;
  if (a === 'reload') {
    if (!p.gun.reloading && p.inventory.ammo[id].mag < wCap(p, id) && p.inventory.ammo[id].reserve > 0) {
      p.gun.reloading = true; p.gun.reloadT = wReload(p, id); p.gun.reloadDur = p.gun.reloadT; p.dirty = true; ok = true;
    }
  } else if (a === 'switch') {
    const slot = m.slot === 'primary' ? 'primary' : 'side';
    if ((slot === 'primary' && p.inventory.primary) || slot === 'side') {
      p.inventory.active = slot; p.gun.reloading = false; p.gun.reloadT = 0; p.dirty = true; ok = true;
    }
  } else if (a === 'revive') {
    // 复活不受安全区门禁限制：死亡时玩家 inZone=false，必须放在最前面判断
    if (!p.alive) {
      ok = true;
      p.stats.score -= REVIVE_COST;
      p.hp = CFG.maxHp; p.alive = true; p.vx = 0; p.vz = 0; p.reviveGuard = 3;
      p.x = ZONE.x; p.z = ZONE.z; p.inZone = true;
      let any = false;
      for (const wid of p.inventory.owned) { const am = p.inventory.ammo[wid]; if (am && (am.mag > 0 || am.reserve > 0)) { any = true; break; } }
      if (!any) p.inventory.ammo[id].mag = wCap(p, id);
      p.dirty = true;
      emit(r, { type: 'revive', pid: p.id, score: p.stats.score });
      if (r.players.size === 1) startWave(r, Math.max(1, r.wave.n));
    }
  } else if (a === 'buyWeapon' && WEAPONS[m.id]) {
    const d = WEAPONS[m.id];
    if (p.inventory.owned.indexOf(m.id) < 0 && p.stats.score >= d.cost && p.stats.score >= 0) {
      p.stats.score -= d.cost;
      p.inventory.owned.push(m.id);
      p.inventory.mods[m.id] = { scope: 0, mag: 'std' };
      p.inventory.unlocks[m.id] = { scope1: false, magSmall: false, magBig: false };
      p.inventory.ammo[m.id] = { mag: wCap(p, m.id), reserve: wReserveMax(p, m.id) };
      if (d.slot === 'primary' && !p.inventory.primary) { p.inventory.primary = m.id; p.inventory.active = 'primary'; }
      else if (d.slot === 'side') { p.inventory.side = m.id; p.inventory.active = 'side'; }
      p.dirty = true; ok = true;
      emit(r, { type: 'toast', pid: p.id, msg: '已购买 ' + d.name + ' · 可在仓库装备' });
    }
  } else if (a === 'equipWeapon' && p.inventory.owned.indexOf(m.id) >= 0) {
    const d = WEAPONS[m.id];
    if (d.slot === 'primary') p.inventory.primary = m.id; else p.inventory.side = m.id;
    p.inventory.active = d.slot; p.gun.reloading = false; p.dirty = true; ok = true;
  } else if (a === 'scope' && SCOPES[m.lv] && p.inventory.owned.indexOf(m.id) >= 0) {
    const lv = Number(m.lv), u = wUnlocks(p, m.id);
    if (lv > 0) {
      const key = 'scope' + lv;
      if (!u[key]) { if (p.stats.score < SCOPES[lv].cost) { ok = false; } else { p.stats.score -= SCOPES[lv].cost; u[key] = true; ok = true; } }
      else ok = true;
    } else ok = true;
    if (ok) { wMods(p, m.id).scope = lv; p.dirty = true; }
  } else if (a === 'mag' && MAG_TYPES[m.mt] && p.inventory.owned.indexOf(m.id) >= 0) {
    const mt = m.mt, u = wUnlocks(p, m.id);
    if (mt !== 'std') {
      const key = mt === 'small' ? 'magSmall' : 'magBig';
      if (!u[key]) { if (p.stats.score < MAG_TYPES[mt].cost) ok = false; else { p.stats.score -= MAG_TYPES[mt].cost; u[key] = true; ok = true; } }
      else ok = true;
    } else ok = true;
    if (ok) { wMods(p, m.id).mag = mt; p.dirty = true; }
  } else if (!p.inZone) {
    // 以下四项只能在安全区内操作
  } else if (a === 'upgrade') {
    if (p.upg.level < ZONE_UPG_MAX && p.stats.score >= upgCost(p)) {
      p.stats.score -= upgCost(p); p.upg.level++; p.dirty = true; ok = true;
      emit(r, { type: 'toast', pid: p.id, msg: '武器伤害升级 Lv.' + (p.upg.level + 1) + ' · 单发 ' + curDamage(p) });
    }
  } else if (a === 'refill') {
    const cost = fullAmmoCost(p);
    if (cost > 0 && payAmmo(p, cost)) { refillAllAmmo(p); p.dirty = true; ok = true;
      emit(r, { type: 'toast', pid: p.id, msg: '全仓库弹药补给完毕 · 花费 ' + cost }); }
  } else if (a === 'buyAmmo') {
    const wid = WEAPONS[m.id] ? m.id : id;
    const qty = clamp(Math.round(Number(m.qty) || 0), 1, ammoMissing(p, wid));
    const cost = qty * ammoUnit(wid);
    if (qty > 0 && payAmmo(p, cost)) {
      const am = p.inventory.ammo[wid], cap = wCap(p, wid), rmax = wReserveMax(p, wid);
      let left = qty;
      const toMag = Math.min(left, cap - am.mag); am.mag += toMag; left -= toMag;
      am.reserve = Math.min(rmax, am.reserve + left);
      p.dirty = true; ok = true;
      emit(r, { type: 'toast', pid: p.id, msg: '补充 ' + WEAPONS[wid].name + ' ' + qty + ' 发 · 花费 ' + cost });
    }
  } else if (a === 'heal') {
    if (p.hp < CFG.maxHp && p.stats.score >= ZONE_HEAL_COST) {
      p.stats.score -= ZONE_HEAL_COST;
      const before = p.hp; p.hp = Math.min(CFG.maxHp, p.hp + ZONE_HEAL_AMT);
      p.dirty = true; ok = true;
      emit(r, { type: 'toast', pid: p.id, msg: '应急医疗 · 生命 +' + Math.round(p.hp - before) });
    }
  }
  if (!ok) send(clients.get(p.id), { t: 'deny', a });
}

function snapshot(r) {
  const zs = [];
  for (const z of r.zombies) {
    zs.push([
      z.id, +z.x.toFixed(2), +z.z.toFixed(2), +z.yaw.toFixed(2), z.hp, z.maxHp,
      +z.scale.toFixed(2), +z.yOff.toFixed(2), z.state === 'rise' ? 0 : z.dead ? 2 : 1,
      z.headless ? 1 : 0, +z.deadT.toFixed(2), +z.hitFlash.toFixed(2),
      z.flinch > 0 ? 1 : 0, z.shirt, z.skin, z.pants
    ]);
  }
  const frozen = Array.from(r.players.values()).some(p => p.alive && p.inZone) ? 1 : 0;
  return {
    t: 'snap', tick: r.t, w: r.wave.n, ws: r.wave.state, wr: r.wave.queue.length,
    wa: aliveCount(r), fz: frozen, zs,
    ps: Array.from(r.players.values()).map(p => ({
      id: p.id, x: +p.x.toFixed(2), z: +p.z.toFixed(2), yaw: +p.yaw.toFixed(2), pitch: +p.pitch.toFixed(2),
      hp: Math.ceil(p.hp), a: p.alive ? 1 : 0, iz: p.inZone ? 1 : 0,
      s: p.stats.score, k: p.stats.kills, g: heldId(p), b: p.gun.reloading ? 1 : 0
    })),
    ev: r.events.splice(0, r.events.length)
  };
}

function tickRoom(r, dt) {
  r.t += dt;
  if (r.started) {
    updatePlayers(r, dt);
    updateWaves(r, dt);
    updateZombies(r, dt);
  }
  flushSelf(r);
  broadcast(r, snapshot(r));
  if (r.players.size === 0 && Date.now() - r.lastActive > ROOM_IDLE) rooms.delete(r.code);
}

/* ---------------- 消息路由 ---------------- */
function handleMsg(c, text) {
  let m;
  try { m = JSON.parse(text); } catch (e) { return; }
  if (!m || typeof m !== 'object') return;
  const r = c.room;
  if (r) r.lastActive = Date.now();

  if (m.t === 'hello') {
    if (m.token && tokens.has(m.token)) {
      const old = clients.get(tokens.get(m.token));
      if (old && old !== c) { leaveRoom(old); old.ws.closed = true; clients.delete(old.id); }
      c.id = tokens.get(m.token);
      clients.set(c.id, c);
    } else {
      c.token = crypto.randomBytes(12).toString('hex');
      tokens.set(c.token, c.id);
    }
    c.name = String(m.name || '幸存者').replace(/[<>\r\n]/g, '').slice(0, 16) || '幸存者';
    send(c, { t: 'welcome', id: c.id, token: c.token, name: c.name });
    return;
  }
  if (m.t === 'create') {
    if (r) leaveRoom(c);
    if (m.name) c.name = String(m.name).replace(/[<>\r\n]/g, '').slice(0, 16) || c.name;
    const nr = makeRoom(c);
    c.room = nr;
    nr.players.set(c.id, makePlayer(c));
    broadcast(nr, { t: 'room', ...roomInfo(nr), you: c.id });
    return;
  }
  if (m.t === 'join') {
    const tr = rooms.get(String(m.code || '').trim());
    if (!tr) { send(c, { t: 'err', msg: '房间不存在或已解散' }); return; }
    if (tr.players.size >= ROOM_MAX && !tr.players.has(c.id)) { send(c, { t: 'err', msg: '房间已满（最多 ' + ROOM_MAX + ' 人）' }); return; }
    if (tr.started) { send(c, { t: 'err', msg: '该房间已开局，暂不允许中途加入' }); return; }
    if (r) leaveRoom(c);
    if (m.name) c.name = String(m.name).replace(/[<>\r\n]/g, '').slice(0, 16) || c.name;
    c.room = tr;
    const p = makePlayer(c);
    tr.players.set(c.id, p);
    broadcast(tr, { t: 'room', ...roomInfo(tr), you: c.id });
    send(c, selfState(p));
    return;
  }
  if (m.t === 'start') {
    if (!r || r.hostId !== c.id) { send(c, { t: 'err', msg: '只有房主可以开始行动' }); return; }
    if (r.started) return;
    r.started = true;
    r.zombies.length = 0;
    // 出生点沿 2.2 米圆环分散，避免多名玩家重叠在相机原点
    const arr = Array.from(r.players.values());
    arr.forEach((p, i) => {
      const ang = i / arr.length * TAU;
      p.x = +(Math.cos(ang) * 2.2).toFixed(2);
      p.z = +(Math.sin(ang) * 2.2).toFixed(2);
      p.yaw = 0; p.pitch = 0;
    });
    startWave(r, 1);
    broadcast(r, { t: 'started', ...roomInfo(r) });
    for (const p of r.players.values()) send(clients.get(p.id), selfState(p));
    return;
  }
  if (m.t === 'leave') { leaveRoom(c); send(c, { t: 'left' }); return; }
  if (m.t === 'ping') { send(c, { t: 'pong', ts: m.ts }); return; }
  if (!r || !r.started) return;
  const p = r.players.get(c.id);
  if (!p) return;

  if (m.t === 'input') {
    p.yaw = clamp(Number(m.yaw) || 0, -1000, 1000);
    p.pitch = clamp(Number(m.pitch) || 0, -1.5, 1.5);
    if (m.k) {
      p.keys.w = !!m.k.w; p.keys.a = !!m.k.a; p.keys.s = !!m.k.s; p.keys.d = !!m.k.d; p.keys.shift = !!m.k.shift;
    }
    p.ads = !!m.ads;
  } else if (m.t === 'fire') {
    doShoot(r, p, m);
  } else if (m.t === 'act') {
    doAction(r, p, m);
  }
}

function leaveRoom(c) {
  const r = c.room;
  if (!r) return;
  c.room = null;
  r.players.delete(c.id);
  if (r.hostId === c.id) {
    const next = r.players.values().next().value;
    r.hostId = next ? next.id : null;
  }
  if (r.players.size === 0) r.lastActive = Date.now();
  broadcast(r, { t: 'room', ...roomInfo(r), you: null });
}

/* ---------------- HTTP + WebSocket 升级 ---------------- */
const STATIC = path.join(__dirname);
const server = http.createServer((req, res) => {
  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel === '/') rel = '/丧尸围城_V1.html';
  const fp = path.join(STATIC, path.basename(rel));
  if (fp !== path.join(STATIC, '丧尸围城_V1.html') && fp !== path.join(STATIC, 'server.js')) {
    res.writeHead(404); res.end('Not found'); return;
  }
  fs.readFile(fp, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': fp.endsWith('.js') ? 'application/javascript; charset=utf-8' : 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});
server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  const c = makeClient(socket);
  socket.on('data', chunk => {
    const ws = c.ws;
    ws.buf = Buffer.concat([ws.buf, chunk]);
    while (ws.buf.length >= 2) {
      const b0 = ws.buf[0], b1 = ws.buf[1], op = b0 & 0x0f, masked = !!(b1 & 0x80);
      let len = b1 & 0x7f, off = 2;
      if (len === 126) { if (ws.buf.length < 4) return; len = ws.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (ws.buf.length < 10) return; len = Number(ws.buf.readBigUInt64BE(2)); off = 10; }
      const maskOff = off;
      if (masked) off += 4;
      if (ws.buf.length < off + len) return;
      let payload = ws.buf.subarray(off, off + len);
      if (masked) {
        const mk = ws.buf.subarray(maskOff, maskOff + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mk[i & 3];
      }
      ws.buf = ws.buf.subarray(off + len);
      if (op === 8) { closeClient(c); leaveRoom(c); clients.delete(c.id); return; }
      if (op === 9) { try { socket.write(wsFrame(10, payload)); } catch (e) {} continue; }
      if (op === 1) handleMsg(c, payload.toString('utf8'));
      if (ws.closed) return;
    }
  });
  socket.on('close', () => { leaveRoom(c); c.ws.closed = true; clients.delete(c.id); });
  socket.on('error', () => { leaveRoom(c); c.ws.closed = true; clients.delete(c.id); });
});

setInterval(() => {
  for (const r of rooms.values()) tickRoom(r, TICK);
}, TICK * 1000);
setInterval(() => {
  for (const c of clients.values()) send(c, { t: 'ping', ts: Date.now() });
}, 15000);

server.listen(PORT, HOST, () => {
  console.log('丧尸围城 联机服务器已启动: ws://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT);
  console.log('本机玩：浏览器打开 http://localhost:' + PORT + '/');
  if (HOST === '0.0.0.0') {
    const os = require('os');
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const ni of nets[name] || []) {
        if (ni.family === 'IPv4' && !ni.internal) {
          console.log('局域网联机（同一 WiFi / 路由器下的朋友）：http://' + ni.address + ':' + PORT + '/');
        }
      }
    }
  }
  console.log('关闭此窗口即停止服务器；保持窗口开着，朋友就能一直连。');
});
