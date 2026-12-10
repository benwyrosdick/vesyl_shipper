// A scripted, verified winning run for VESYL Shipper.
//
// Why this exists: the only honest way to tune the level timer is to know how long a
// competent run actually takes. Hand-estimating it is not enough — the route needs a
// three-hop platform chain with narrow entry windows, and the hop timings come out of a
// fixed-point integrator that hand arithmetic gets wrong.
//
// The route:
//   spawn (x40, ground)
//     -> walk right, jump onto PLAT1   (top 144, x [184,248))
//     -> walk left to PLAT1's lip, jump left onto SHELF_MID (top 120, x [104,152))
//     -> jump left onto SHELF_HIGH     (top  96, x [ 24, 72))
//     -> hold B to pick the package up
//     -> walk right off the shelf, drop to the floor
//     -> run right (B = carry + run) into the truck zone (x 400-480) -> WIN
//
// Platforms are one-way: `collide_vertical` returns early while vel_y < 0, so a jump
// passes up through a surface and only lands on the way down, with feet in [top, top+8).

import { play } from "./harness.js";

const byte = (g, n) => g.mem[g.labels.get(n)];
const s8 = v => (v >= 128 ? v - 256 : v);
export const velY = g => s8(byte(g, "vel_y"));
export const velX = g => s8(byte(g, "vel_x"));
export const feet = g => g.playerY + 16;
export const onFloor = g => byte(g, "on_ground") === 1;

/**
 * World X of forklift i, from its lo/hi byte pair.
 *
 * The forklifts roam [FORKLIFT_MIN_X, FORKLIFT_MAX_H<<8 | FORKLIFT_MAX_L] = [24, 384],
 * not the [24,128] the old CLAUDE.md claimed. They therefore cover most of the route
 * to the truck, and a side hit calls forklift_knock_package which clears has_package.
 * A bot that just runs right loses the box around x=342 and can never win.
 */
export function forkliftX(g, i) {
  return g.mem[g.labels.get("forklift_x_lo") + i] |
       (g.mem[g.labels.get("forklift_x_hi") + i] << 8);
}

/**
 * Hold a direction until worldX is within `tol` of target.
 *
 * The default tol is NOT 0 by accident. The player moves at 1.5 px/frame, so an
 * exact-equality test is unreliable: walking left can step from 109 to 107 and skip the
 * target entirely. The loop then reverses and walks back in from the wrong side,
 * arriving with momentum pointed the opposite way to the one you asked for. That cost a
 * full platform hop before it was spotted.
 */
export function walkTo(g, target, tol = 2, maxFrames = 400) {
  let cur = null;
  for (let f = 0; f < maxFrames; f++) {
    if (Math.abs(g.worldX - target) <= tol) break;
    const want = g.worldX < target ? "RIGHT" : "LEFT";
    if (want !== cur) {
      if (cur) g.release(cur);
      g.hold(want);
      cur = want;
    }
    g.step(1);
  }
  if (cur) g.release(cur);
  return Math.abs(g.worldX - target) <= tol;
}

/**
 * Full-height jump (A held throughout — releasing early triggers the jump cut).
 * Steers toward steerTo with bang-bang control and a deadband so it does not
 * oscillate around the target while momentum carries it.
 *
 * Lands when vel_y >= 0 and on_ground, after frame 2 — on_ground alone is not enough,
 * it can read 1 for a frame while still rising because probe_support runs before the
 * jump is applied.
 */
export function jump(g, { steerTo = null, deadband = 3, maxFrames = 80, trace = null } = {}) {
  if (g.isDown && g.isDown("A")) { g.release("A"); g.step(1); }
  g.hold("A");
  let cur = null;
  for (let f = 0; f < maxFrames; f++) {
    if (steerTo !== null && f > 0) {
      const dx = steerTo - g.worldX;
      const want = Math.abs(dx) <= deadband ? null : dx > 0 ? "RIGHT" : "LEFT";
      if (want !== cur) {
        if (cur) g.release(cur);
        if (want) g.hold(want);
        cur = want;
      }
    }
    g.step(1);
    if (trace) trace(f, g);
    if (f > 2 && velY(g) >= 0 && onFloor(g)) break;
  }
  g.release("A");
  if (cur) g.release(cur);
  return { x: g.worldX, feet: feet(g), landed: onFloor(g) };
}

/**
 * Run the whole level. Returns timing plus a per-phase trace so a failure is
 * diagnosable instead of just "state != 2".
 */
export function winningRun({ trace = null, startFrames = 0 } = {}) {
  const g = play();
  const t0 = startFrames;
  const phases = [];
  const note = (name) => {
    const p = { name, x: g.worldX, feet: feet(g), frames: g.frameCount - t0 };
    phases.push(p);
    if (trace) trace.log(name, p);
    return p;
  };

  note("start");

  // 1. ground -> PLAT1. Walk right until under it, then jump straight up.
  walkTo(g, 196);
  note("under PLAT1");
  jump(g, { steerTo: 200 });
  note("on PLAT1");

  // 2. PLAT1 -> SHELF_MID. Stand near the left lip so the leftward gap is short.
  // Approaching from the right means LEFT momentum at takeoff, which is the direction
  // the next hop needs.
  walkTo(g, 172);
  note("PLAT1 lip");
  jump(g, { steerTo: 132 });
  note("on SHELF_MID");

  // 3. SHELF_MID -> SHELF_HIGH. The overlap test lets the player stand as far left as
  // x=90 on a surface that starts at 104, so start from the far lip.
  walkTo(g, 100);
  note("SHELF_MID lip");
  jump(g, { steerTo: 58 });
  note("on SHELF_HIGH");

  // 4. Pick up. B must be held; a bare has_package store is cleared next frame.
  g.hold("B");
  g.step(2);
  note("package held");
  const carrying = byte(g, "has_package") === 1;

  // 5. Run right into the truck, jumping over forklifts.
  // B must stay held for this whole leg: releasing it drops the package. And the
  // forklifts roam to x=384, so a blind run gets the box knocked off around x=342.
  g.hold("B");
  g.hold("RIGHT");
  let winFrame = null;
  let backOnFloor = false;
  let jumps = 0;
  for (let f = 0; f < 1200; f++) {
    if (onFloor(g)) {
      if (g.isDown("A")) g.release("A");
      // Jump when a forklift is close enough ahead to be worth clearing. The
      // carrying jump still rises 32px, comfortably above the 16px-tall forklift.
      const threat = [0, 1].some(i => {
        const d = forkliftX(g, i) - g.worldX;
        return d > 2 && d < 44;
      });
      if (threat) { g.hold("A"); jumps++; }
    } else {
      g.hold("A"); // hold through the whole rise; releasing early triggers the jump cut
    }
    g.step(1);
    if (!backOnFloor && onFloor(g) && g.worldX > 160) {
      backOnFloor = true;
      note("back on the floor");
    }
    if (g.get("game_state") !== 1) { winFrame = g.frameCount - t0; break; }
  }
  g.releaseAll();

  return {
    won: g.get("game_state") === 2,
    state: g.get("game_state"),
    carrying,
    frames: winFrame,
    seconds: winFrame === null ? null : winFrame / 60,
    timerLeft: byte(g, "timer_sec"),
    jumps,
    phases,
    game: g,
  };
}
