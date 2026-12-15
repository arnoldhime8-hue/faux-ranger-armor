// faux-ranger-armor v3 — original controller written for the battle.training
// Bot Bounty test (promotedby.ai). Draft: 2x APC + MBT + drone (12 pts).
// Idea: APCs capture at double weight, so take the heavy centre early with
// APC+MBT, send the second APC to the best flank, and let the drone spot.
// All numbers are read from h.rules at runtime where the API exposes them.

const FP = 65536;

let H = null;          // hello payload
let W = 0, HH = 0;     // map size in tiles
let passable = null;   // Uint8Array, ground passability from terrainSpeed
let clearance = null;  // Uint8Array, impassable-neighbour count per tile
let fields = [];       // BFS distance field per objective (Int32Array)
let spawnField = null; // BFS distance field back to own spawn
let memory = {};       // enemy id -> last seen state + velocity estimate
let unitState = {};    // own unit id -> {blockedUntil, dodgeX, dodgeY, dodgeUntil}
let lastSay = -999;

function tileOf(x, y) {
  let tx = Math.floor(x / FP), ty = Math.floor(y / FP);
  if (tx < 0) tx = 0; if (ty < 0) ty = 0;
  if (tx >= W) tx = W - 1; if (ty >= HH) ty = HH - 1;
  return ty * W + tx;
}

function bfsField(sx, sy) {
  const dist = new Int32Array(W * HH).fill(-1);
  // find a passable start tile near (sx, sy)
  let start = -1;
  outer:
  for (let r = 0; r < 12; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const x = sx + dx, y = sy + dy;
        if (x < 0 || y < 0 || x >= W || y >= HH) continue;
        if (passable[y * W + x]) { start = y * W + x; break outer; }
      }
    }
  }
  if (start < 0) return dist;
  const queue = new Int32Array(W * HH);
  let qh = 0, qt = 0;
  queue[qt++] = start; dist[start] = 0;
  while (qh < qt) {
    const cur = queue[qh++];
    const cx = cur % W, cy = (cur / W) | 0, d = dist[cur] + 1;
    if (cx > 0 && passable[cur - 1] && dist[cur - 1] < 0) { dist[cur - 1] = d; queue[qt++] = cur - 1; }
    if (cx < W - 1 && passable[cur + 1] && dist[cur + 1] < 0) { dist[cur + 1] = d; queue[qt++] = cur + 1; }
    if (cy > 0 && passable[cur - W] && dist[cur - W] < 0) { dist[cur - W] = d; queue[qt++] = cur - W; }
    if (cy < HH - 1 && passable[cur + W] && dist[cur + W] < 0) { dist[cur + W] = d; queue[qt++] = cur + W; }
  }
  return dist;
}

function angleDiff(a, b) {
  let d = (a - b) % 4096;
  if (d > 2048) d -= 4096;
  if (d < -2048) d += 4096;
  return d;
}

function angleTo(x0, y0, x1, y1) {
  let a = Math.atan2(y1 - y0, x1 - x0) * 4096 / (2 * Math.PI);
  a = Math.round(a) % 4096;
  return a < 0 ? a + 4096 : a;
}

function distTiles(x0, y0, x1, y1) {
  const dx = (x1 - x0) / FP, dy = (y1 - y0) / FP;
  return Math.sqrt(dx * dx + dy * dy);
}

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

// Steer a ground unit toward (tx, ty), following the BFS field of objective
// `fieldIdx` when given so it routes around buildings/water/ruins.
function driveOrder(u, tx, ty, fieldIdx, arriveTiles) {
  const d = distTiles(u.x, u.y, tx, ty);
  if (d <= arriveTiles) return { throttle: 0, steer: 0, arrived: true };
  let gx = tx, gy = ty;
  if (fieldIdx >= 0 && fields[fieldIdx]) {
    // pick the best tile in a 7x7 neighbourhood by field distance, then aim
    // a couple of tiles past the unit in that direction (gradient descent)
    const field = fields[fieldIdx];
    const ux = Math.floor(u.x / FP), uy = Math.floor(u.y / FP);
    let best = 1e18, bx = ux, by = uy;
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const x = ux + dx, y = uy + dy;
        if (x < 0 || y < 0 || x >= W || y >= HH) continue;
        const i = y * W + x;
        if (!passable[i]) continue;
        const fd = field[i];
        if (fd < 0) continue;
        const score = fd + 0.35 * Math.sqrt(dx * dx + dy * dy) + clearance[i] * 0.9;
        if (score < best) { best = score; bx = x; by = y; }
      }
    }
    if (best < 1e17) { gx = (bx + 0.5) * FP; gy = (by + 0.5) * FP; }
    // close to the goal, aim straight at it for precise parking
    if (d < 6) { gx = tx; gy = ty; }
  }
  const want = angleTo(u.x, u.y, gx, gy);
  const diff = angleDiff(want, u.heading);
  const steer = clamp(diff * 90, -FP, FP);
  let throttle = FP;
  const ad = Math.abs(diff);
  if (ad > 1400) throttle = 9000;            // nearly facing away: turn first
  else if (ad > 700) throttle = 30000;
  else if (ad > 320) throttle = 50000;
  if (d < 3) throttle = Math.min(throttle, 26000);
  return { throttle: throttle, steer: steer, arrived: false };
}

function flyOrder(u, tx, ty, arriveTiles) {
  const d = distTiles(u.x, u.y, tx, ty);
  if (d <= arriveTiles) return { throttle: 0, steer: 0, arrived: true };
  const want = angleTo(u.x, u.y, tx, ty);
  const diff = angleDiff(want, u.heading);
  const steer = clamp(diff * 90, -FP, FP);
  let throttle = FP;
  if (Math.abs(diff) > 900) throttle = 24000;
  if (d < 4) throttle = Math.min(throttle, 30000);
  return { throttle: throttle, steer: steer, arrived: false };
}

const THREAT = { mbt: 5, missile: 5, artillery: 4, apc: 3, scout: 2, engineer: 2, drone: 1 };

globalThis.controller = {
  draft(h) {
    return ["apc", "apc", "mbt", "drone"];
  },

  hello(h) {
    H = h;
    W = h.map.width; HH = h.map.height;
    const speed = (h.rules && h.rules.terrainSpeed) || null;
    passable = new Uint8Array(W * HH);
    for (let i = 0; i < W * HH; i++) {
      const c = h.map.terrain[i];
      passable[i] = speed ? (speed[c] > 0 ? 1 : 0)
        : (c === 2 || c === 4 || c === 6 || c === 8 ? 0 : 1);
    }
    clearance = new Uint8Array(W * HH);
    for (let y = 0; y < HH; y++) {
      for (let x = 0; x < W; x++) {
        let n = 0;
        if (x === 0 || !passable[y * W + x - 1]) n++;
        if (x === W - 1 || !passable[y * W + x + 1]) n++;
        if (y === 0 || !passable[(y - 1) * W + x]) n++;
        if (y === HH - 1 || !passable[(y + 1) * W + x]) n++;
        clearance[y * W + x] = n;
      }
    }
    fields = [];
    for (let i = 0; i < h.objectives.length; i++) {
      const o = h.objectives[i];
      fields.push(bfsField(Math.floor(o.x / FP), Math.floor(o.y / FP)));
    }
    const sp = h.map.spawns[h.side];
    spawnField = bfsField(sp[0], sp[1]);
    memory = {}; unitState = {}; lastSay = -999;
  },

  tick(o) {
    const orders = [];
    const tick = o.tick;
    const rules = H.rules || {};
    const unitRules = rules.units || {};

    // --- contact memory with velocity estimate ---
    const seenNow = {};
    for (const c of o.contacts) {
      seenNow[c.id] = true;
      const prev = memory[c.id];
      let vx = 0, vy = 0;
      if (prev && tick > prev.tick) {
        const dt = tick - prev.tick;
        vx = (c.x - prev.x) / dt; vy = (c.y - prev.y) / dt;
        // cap absurd estimates (teleporting sightings)
        const cap = 0.45 * FP;
        vx = clamp(vx, -cap, cap); vy = clamp(vy, -cap, cap);
      }
      memory[c.id] = { id: c.id, kind: c.kind, x: c.x, y: c.y, vx: vx, vy: vy,
        hpFrac: c.hpFrac, tick: tick };
    }
    // fresh contacts (seen within the last 3 s), projected to now
    const fresh = [];
    for (const id in memory) {
      const m = memory[id];
      if (tick - m.tick > 60) { delete memory[id]; continue; }
      fresh.push({ id: m.id, kind: m.kind, hpFrac: m.hpFrac, age: tick - m.tick,
        x: m.x + m.vx * (tick - m.tick), y: m.y + m.vy * (tick - m.tick),
        vx: m.vx, vy: m.vy });
    }

    const mine = o.units.filter(u => u.alive);
    const apcs = mine.filter(u => u.kind === "apc");
    const mbts = mine.filter(u => u.kind === "mbt");
    const drones = mine.filter(u => u.kind === "drone");
    const others = mine.filter(u => u.kind !== "apc" && u.kind !== "mbt" && u.kind !== "drone");

    // --- objective assignment ---
    const objs = o.objectives.map((ob, i) => ({
      i: i, x: ob.x, y: ob.y, radius: ob.radius, weight: ob.weight,
      owner: ob.owner, state: ob.state
    }));
    const byWeight = objs.slice().sort((a, b) => b.weight - a.weight);
    const heavy = byWeight[0];
    const flanks = byWeight.slice(1);
    // best flank for the second APC: weight per travel distance from spawn side
    let flank = null, flankScore = -1;
    const anchor = apcs.length > 1 ? apcs[1] : (apcs[0] || mbts[0]);
    for (const f of flanks) {
      const d = anchor ? distTiles(anchor.x, anchor.y, f.x, f.y) : 60;
      const s = f.weight / (18 + d);
      if (s > flankScore) { flankScore = s; flank = f; }
    }
    if (!flank) flank = heavy;

    const enemySpawn = H.map.spawns[1 - H.side];
    const esx = enemySpawn[0] * FP, esy = enemySpawn[1] * FP;

    function pickTarget(u, maxRangeTiles) {
      let best = null, bestScore = -1e18;
      for (const c of fresh) {
        const d = distTiles(u.x, u.y, c.x, c.y);
        if (d > maxRangeTiles * 1.12) continue;
        // focus fire: weak + threatening + close; drones only if close (APC AA)
        let s = (1 - c.hpFrac / FP) * 60 + (THREAT[c.kind] || 2) * 7 - d * 0.55 - c.age * 0.25;
        if (c.kind === "drone") {
          // MBT main gun cannot hit drones in Season 3; APC AA kills the
          // spotter first so missile carriers lose their lock.
          if (u.kind === "mbt") continue;
          s += (u.kind === "apc" && d < 14) ? 55 : -45;
        }
        if (c.kind === "missile") s += 18;
        if (s > bestScore) { bestScore = s; best = { c: c, d: d }; }
      }
      return best;
    }

    function combatOrder(u, goal, fieldIdx) {
      const st = unitState[u.id] || (unitState[u.id] = {});
      const ur = unitRules[u.kind] || {};
      const gun = ur.gun || {};
      const rangeTiles = gun.maxRange ? gun.maxRange / FP : (u.kind === "mbt" ? 30 : 14);
      const shellSpeed = gun.shellSpeed || (2.2 * FP); // Q16 tiles/tick
      const tgt = pickTarget(u, rangeTiles);

      // artillery dodge overrides everything for a moment
      let dodge = null;
      for (const inc of o.incoming || []) {
        if (inc.ticks <= 26 && distTiles(u.x, u.y, inc.x, inc.y) < 4.2) { dodge = inc; break; }
      }
      if (dodge) {
        const away = angleTo(dodge.x, dodge.y, u.x, u.y);
        const dx = Math.cos(away * 2 * Math.PI / 4096), dy = Math.sin(away * 2 * Math.PI / 4096);
        st.dodgeX = u.x + Math.round(dx * 7 * FP);
        st.dodgeY = u.y + Math.round(dy * 7 * FP);
        st.dodgeUntil = tick + 22;
      }

      let move;
      const hpFrac = u.maxHp ? u.hp / u.maxHp : 1;
      if (st.dodgeUntil && tick < st.dodgeUntil) {
        move = driveOrder(u, st.dodgeX, st.dodgeY, -1, 0.5);
      } else if (u.blocked) {
        // back out and swing the hull, then re-route next ticks
        move = { throttle: -42000, steer: (u.id % 2 ? 1 : -1) * FP, arrived: false };
      } else if (tgt && tgt.d < (u.kind === "mbt" ? 11 : 6.5) && tgt.c.kind !== "drone") {
        // too close: reverse away while keeping the gun on target
        const want = angleTo(u.x, u.y, tgt.c.x, tgt.c.y);
        move = { throttle: -38000, steer: clamp(angleDiff(want, u.heading) * 90, -FP, FP), arrived: false };
      } else if (tgt && u.reload <= 4 && tgt.d <= rangeTiles * 0.99) {
        move = { throttle: 0, steer: 0, arrived: true }; // halt: no move dispersion
      } else if (hpFrac < 0.16 && tgt && tgt.d < 20) {
        const sp = H.map.spawns[H.side];
        move = driveOrder(u, sp[0] * FP, sp[1] * FP, -1, 2);
      } else {
        move = driveOrder(u, goal.x, goal.y, fieldIdx, goal.arrive);
      }

      const order = { id: u.id, throttle: Math.round(move.throttle), steer: Math.round(move.steer) };
      if (tgt) {
        const lead = (tgt.d * FP) / shellSpeed; // ticks of shell flight
        const ax = Math.round(tgt.c.x + tgt.c.vx * lead * 0.92);
        const ay = Math.round(tgt.c.y + tgt.c.vy * lead * 0.92);
        order.aimAt = [ax, ay];
        if (u.reload <= 0 && tgt.d <= rangeTiles * 0.99 && tgt.c.age <= 12) {
          // friendly-fire lane check: do not shoot through a friendly hull
          let clear = true;
          for (const f of mine) {
            if (f.id === u.id || f.kind === "drone") continue;
            const fx = f.x - u.x, fy = f.y - u.y;
            const tx = ax - u.x, ty = ay - u.y;
            const len2 = tx * tx + ty * ty;
            if (len2 <= 0) continue;
            const t = (fx * tx + fy * ty) / len2;
            if (t <= 0.06 || t >= 0.94) continue;
            const px = u.x + tx * t - f.x, py = u.y + ty * t - f.y;
            if (px * px + py * py < (1.7 * FP) * (1.7 * FP)) { clear = false; break; }
          }
          if (clear) order.fire = [ax, ay];
        }
      } else {
        // turret watches the enemy approach while travelling/holding
        order.aimAt = [Math.round(esx), Math.round(esy)];
      }
      return order;
    }

    // APC 1: heavy objective, park inside the radius
    if (apcs[0]) {
      const r = (heavy.radius || 6 * FP) / FP;
      orders.push(combatOrder(apcs[0],
        { x: heavy.x, y: heavy.y, arrive: Math.max(0.6, r * 0.35) }, heavy.i));
    }
    // APC 2: best flank (or heavy if it is the only point / late game push)
    if (apcs[1]) {
      const latePush = tick > 3600 && flank.owner === o.side;
      const goalObj = latePush ? heavy : flank;
      const r = (goalObj.radius || 6 * FP) / FP;
      // offset parking spot so the two APCs do not stack on one tile
      const off = goalObj === heavy ? 2.6 * FP : 0;
      const dirx = heavy.x - esx, diry = heavy.y - esy;
      const len = Math.sqrt(dirx * dirx + diry * diry) || 1;
      orders.push(combatOrder(apcs[1], {
        x: Math.round(goalObj.x + (dirx / len) * off),
        y: Math.round(goalObj.y + (diry / len) * off),
        arrive: Math.max(0.6, r * 0.35)
      }, goalObj.i));
    }
    // MBT: screen the heavy objective from the enemy side, inside the radius
    for (const m of mbts) {
      const r = (heavy.radius || 6 * FP) / FP;
      const dirx = esx - heavy.x, diry = esy - heavy.y;
      const len = Math.sqrt(dirx * dirx + diry * diry) || 1;
      const off = Math.max(0, r - 1.6) * FP;
      // out of main-gun ammo: go home and resupply instead of sitting useless
      if (m.ammo === 0) {
        const sp = H.map.spawns[H.side];
        orders.push(combatOrder(m, { x: sp[0] * FP, y: sp[1] * FP, arrive: 1.5 }, -1));
      } else {
        orders.push(combatOrder(m, {
          x: Math.round(heavy.x + (dirx / len) * off),
          y: Math.round(heavy.y + (diry / len) * off),
          arrive: 1.2
        }, heavy.i));
      }
    }
    // Drone: spot over the heavy objective, biased toward the enemy; flee AA
    for (const d of drones) {
      let tx = heavy.x + (esx - heavy.x) * 0.16;
      let ty = heavy.y + (esy - heavy.y) * 0.16;
      // slow orbit so it is not a sitting target
      const ph = (tick / 160 + d.id) % (2 * Math.PI);
      tx += Math.cos(ph) * 5 * FP; ty += Math.sin(ph) * 5 * FP;
      let threat = null;
      for (const c of fresh) {
        if (c.kind === "apc" || c.kind === "scout") {
          if (distTiles(d.x, d.y, c.x, c.y) < 13) { threat = c; break; }
        }
      }
      if (threat) {
        tx = d.x + (d.x - threat.x) * 1.6;
        ty = d.y + (d.y - threat.y) * 1.6;
      }
      const mv = flyOrder(d, Math.round(tx), Math.round(ty), 1.5);
      orders.push({ id: d.id, throttle: Math.round(mv.throttle), steer: Math.round(mv.steer) });
    }
    // anything unexpected (draft refused etc.): send it to the heavy point
    for (const u of others) {
      orders.push(combatOrder(u, { x: heavy.x, y: heavy.y, arrive: 1.5 }, heavy.i));
    }

    const out = { units: orders };
    if (tick - lastSay >= 400 && o.canMove) {
      lastSay = tick;
      out.say = "APCs take points, MBT screens centre, drone spots";
    }
    return out;
  }
};
