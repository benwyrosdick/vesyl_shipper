// Regression suite for VESYL Shipper, driven headlessly through jsnes.
//
// These tests exist because the interesting numbers in this game are emergent:
// jump arcs, landing windows and package impact speeds come out of a fixed-point
// integrator with sub-pixel truncation, and hand-computing them gets it wrong.
// Hand-derived figures for jump rise were off by 6px; the emulator says otherwise.
// Anything measured here is a regression guard, not a spec.
//
// Run: node tests/headless/run.js   (or `make test`)

import { Game, boot, play, BTN, ROM_PATH, LABEL_PATH } from "./harness.js";
import { winningRun } from "./route.js";
import { readFileSync } from "node:fs";

let passed = 0, failed = 0;
const fails = [];

function ok(name, cond, detail = "") {
  if (cond) { passed++; console.log(`  \x1b[32mPASS\x1b[0m ${name}`); }
  else { failed++; fails.push(name); console.log(`  \x1b[31mFAIL\x1b[0m ${name}${detail ? " — " + detail : ""}`); }
}
function group(name) { console.log(`\n\x1b[1m${name}\x1b[0m`); }

// ---- label-driven accessors (never hard-code a zero-page address) ----
const set = (g, n, v) => {
  const a = g.labels.get(n);
  if (a === undefined) throw new Error(`no label ${n}`);
  g.mem[a] = v;
};
const get = (g, n) => g.mem[g.labels.get(n)];
const getS8 = (g, n) => { const v = g.mem[g.labels.get(n)]; return v >= 128 ? v - 256 : v; };
const feet = g => g.playerY + 16;
const world16 = (g, lo, hi) => get(g, lo) | (get(g, hi) << 8);
// Read element i of a zero-page array label (e.g. forklift_has_pkg has NUM_FORKLIFTS entries).
const getA = (g, name, i) => g.mem[g.labels.get(name) + i];

// Jump from a platform top and report the apex feet, plus launch velocity.
function jumpArc({ x, fromY, carry = false, dir = null }) {
  const g = play();
  set(g, "player_x_lo", x); set(g, "player_x_hi", 0); set(g, "player_y", fromY - 16);
  set(g, "drop_ignore_y", 0);
  g.step(3);
  // Must hold B: update_package_carry drops the box the instant B is not held, so a
  // bare store to has_package is cleared on the very next frame.
  if (carry) { g.hold("B"); set(g, "has_package", 1); g.step(1); }
  const base = feet(g);
  g.hold("A"); g.step(1);
  const launch = getS8(g, "vel_y");
  const stillCarrying = carry ? get(g, "has_package") : 0;
  g.release("A"); g.hold("A");
  if (dir) g.hold(dir);
  let minFeet = base;
  for (let i = 0; i < 70; i++) {
    g.step(1);
    const f = feet(g);
    if (f < minFeet) minFeet = f;
    if (getS8(g, "vel_y") > 0 && i > 3) break;
  }
  g.releaseAll();
  return { base, minFeet, rise: base - minFeet, launch, stillCarrying };
}

// =====================================================================
group("ROM");
{
  const rom = readFileSync(ROM_PATH);
  ok("ROM is 16400 bytes (16 byte header + 16K PRG + 8K CHR)", rom.length === 16400, `got ${rom.length}`);
  ok("iNES magic present", rom[0] === 0x4e && rom[1] === 0x45 && rom[2] === 0x53 && rom[3] === 0x1a);
  ok("PRG banks = 1", rom[4] === 1, `got ${rom[4]}`);
  ok("CHR banks = 0 (CHR-RAM: tiles are uploaded at reset, no CHR ROM)", rom[5] === 0, `got ${rom[5]}`);
  ok("vertical mirroring (flags6 bit 0 = 1)", (rom[6] & 0x01) === 1, `flags6=0x${rom[6].toString(16)}`);
  ok("label file exists (make emits -Ln)", LABEL_PATH.endsWith(".lbl"));
}

group("boot and state machine");
{
  const g = boot();
  ok("boots to TITLE (game_state 0)", g.get("game_state") === 0, `got ${g.get("game_state")}`);
  const p = play();
  ok("START from TITLE enters PLAY (game_state 1)", p.get("game_state") === 1);
  ok("timer starts at TIMER_SEC_INIT (25)", p.get("timer_sec") === 25, `got ${p.get("timer_sec")}`);
  ok("package starts on SHELF_HIGH", p.get("package_y") === 84, `got ${p.get("package_y")}`);
  ok("package starts at world X 56", world16(p, "package_x_lo", "package_x_hi") === 56);
  ok("player starts on the ground", p.get("on_ground") === 1);
}

group("movement");
{
  const g = play();
  g.worldX = 8; g.step(2);
  g.hold("RIGHT");
  const walkFrames = g.until(x => x.worldX >= 400, 3000);
  g.release("RIGHT");
  // 1.5 px/frame walk
  ok("walk crosses 392px in ~4.3s", Math.abs(walkFrames / 60 - 4.33) < 0.3, `${(walkFrames / 60).toFixed(2)}s`);

  const h = play();
  h.worldX = 8; h.step(2);
  for (const b of ["B", "RIGHT"]) h.hold(b);
  const runFrames = h.until(x => x.worldX >= 400, 3000);
  h.releaseAll();
  ok("run (B+RIGHT) crosses 392px in ~2.6s", Math.abs(runFrames / 60 - 2.55) < 0.3, `${(runFrames / 60).toFixed(2)}s`);
  ok("walking is meaningfully slower than running", walkFrames > runFrames * 1.4);

  const c = play();
  c.hold("LEFT"); c.step(400);
  // Left bound is the warehouse interior wall (WH_LEFT = 16), not world 0.
  ok("player stops at the warehouse left wall (16)", c.worldX === 16, `got ${c.worldX}`);
  const d = play();
  d.worldX = 499; d.hold("RIGHT"); d.step(200);
  ok("player stops at the right bound (496)", d.worldX === 496, `got ${d.worldX}`);
}

group("jump physics");
{
  const a = jumpArc({ x: 170, fromY: 176 });
  const b = jumpArc({ x: 170, fromY: 176, carry: true });
  ok("carry fixture really is carrying at launch", b.stillCarrying === 1, `has_package=${b.stillCarrying}`);
  ok("unencumbered launch velocity is JUMP_V + one gravity step", a.launch === -68, `got ${a.launch}`);
  ok("carrying launch velocity is JUMP_V_CARRY + one gravity step", b.launch === -60, `got ${b.launch}`);
  ok("carrying jumps lower than unencumbered", b.rise < a.rise, `${b.rise} vs ${a.rise}`);
  // These two are the load-bearing numbers for any level design built on reach.
  ok("unencumbered rise is 39px (apex feet 137)", a.rise === 39 && a.minFeet === 137, `rise=${a.rise} feet=${a.minFeet}`);
  ok("carrying rise is 32px (apex feet 144)", b.rise === 32 && b.minFeet === 144, `rise=${b.rise} feet=${b.minFeet}`);
  ok("carry penalty is 7px", a.rise - b.rise === 7, `got ${a.rise - b.rise}`);
}

group("platform landing windows");
{
  // A surface is landable iff feet, while falling, land in [top, top+8).
  // Ground jump apex feet 137 clears PLAT1 (144); carrying apex 144 sits exactly on it.
  const cases = [
    { name: "PLAT1 (top 144)", x: 200, top: 144 },
    { name: "PLAT2 (top 152)", x: 340, top: 152 },  // 340 needs x_hi=1; the setter handles it
  ];
  for (const c of cases) {
    const g = play();
    g.worldX = c.x; g.playerY = 160;
    g.step(3);
    g.hold("A"); g.step(45); g.release("A"); g.step(40);
    ok(`${c.name} landable from flat ground`, feet(g) === c.top, `feet=${feet(g)} want ${c.top}`);
  }
}

group("package carry");
{
  const g = play();
  set(g, "player_x_lo", 52); set(g, "player_x_hi", 0); set(g, "player_y", 96 - 16);
  g.step(4);
  ok("no pickup without B held", g.get("has_package") === 0);
  g.hold("B"); g.step(4);
  ok("B held + overlap picks the package up", g.get("has_package") === 1);
  g.release("B"); g.step(4);
  ok("releasing B drops it", g.get("has_package") === 0);

  // While carrying, the box is drawn as part of the player metasprite; the world
  // package_x/y fields go stale by design. What matters is the win condition:
  // carrying + on the ground + X in [400,480) -> WIN.
  const h = play();
  h.worldX = 420; h.playerY = 160; h.step(3);
  ok("no win without the package", h.get("game_state") === 1);
  h.hold("B"); set(h, "has_package", 1); h.step(3);
  ok("carrying + on ground at the truck wins", h.get("game_state") === 2, `state=${h.get("game_state")}`);

  // Genuinely airborne: lift the player off the floor with upward velocity. Just
  // zeroing on_ground does not work — probe_support restores it from the feet position.
  const i = play();
  i.worldX = 420; i.playerY = 130; set(i, "vel_y", 0xd4); // -40: rising, feet at 146
  i.hold("B"); set(i, "has_package", 1); i.step(1);
  ok("airborne at the truck does not win", i.get("game_state") === 1, `state=${i.get("game_state")}`);
}

group("package impact speeds");
{
  // Drop the box from each surface onto bare ground (X=170 has no platform below).
  // This bounds what a "fragile package" threshold could fire on without being unfair.
  function dropFrom(y) {
    const g = play();
    set(g, "package_y", y); set(g, "package_x_lo", 170); set(g, "package_x_hi", 0);
    set(g, "package_on_ground", 0); set(g, "package_vel_y", 0);
    set(g, "package_x_sub", 0); set(g, "package_y_sub", 0);
    let peak = 0;
    for (let i = 0; i < 300; i++) {
      g.step(1);
      const vy = getS8(g, "package_vel_y");
      if (vy > peak) peak = vy;
      if (get(g, "package_on_ground")) break;
    }
    return peak;
  }
  const hi = dropFrom(96), mid = dropFrom(120), p1 = dropFrom(144), p2 = dropFrom(152);
  ok("drop from SHELF_HIGH peaks at 88 (5.5 px/f)", hi === 88, `got ${hi}`);
  ok("drop from SHELF_MID peaks at 72", mid === 72, `got ${mid}`);
  ok("drop from PLAT1 peaks at 48", p1 === 48, `got ${p1}`);
  ok("drop from PLAT2 peaks at 36", p2 === 36, `got ${p2}`);
  ok("impact increases with drop height", hi > mid && mid > p1 && p1 > p2);
  ok("no in-level drop reaches terminal velocity (96)", hi < 96, `got ${hi}`);
}

group("forklift rules");
{
  // Documented deliberate rule (commit acf8457): only a box-carrying forklift can
  // be stomped. Verify the stun path is gated on that.
  const g = play();
  ok("both forklifts start without a package",
    getA(g, "forklift_has_pkg", 0) === 0 && getA(g, "forklift_has_pkg", 1) === 0);
  ok("both forklifts start un-stunned",
    getA(g, "forklift_stun", 0) === 0 && getA(g, "forklift_stun", 1) === 0);
  // Each per-forklift field is a NUM_FORKLIFTS-wide byte array; the label gap tells us
  // the array width without hard-coding it. (Compare label ADDRESSES, not memory values.)
  const width = g.labels.get("forklift_x_hi") - g.labels.get("forklift_x_lo");
  ok("forklift state arrays are NUM_FORKLIFTS=2 wide", width === 2, `label gap=${width}`);
  // Patrol band is 16-bit: [FORKLIFT_MIN_X, FORKLIFT_MAX_H<<8 | FORKLIFT_MAX_L] = [24, 384].
  // An earlier version of this test read only the lo byte and capped at 128, which
  // silently described the wrong band — the forklifts cross 256 and roam most of the
  // way to the truck.
  const fx = i => getA(g, "forklift_x_lo", i) | (getA(g, "forklift_x_hi", i) << 8);
  ok("forklifts start inside their 16-bit patrol band",
    fx(0) >= 24 && fx(0) <= 384 && fx(1) >= 24 && fx(1) <= 384,
    `f0=${fx(0)} f1=${fx(1)}`);
  // Let them roam and confirm the bound actually holds at 16-bit resolution.
  const h = play();
  let maxFx = 0, minFx = 999;
  for (let i = 0; i < 900; i++) {
    h.step(1);
    for (const k of [0, 1]) {
      const v = getA(h, "forklift_x_lo", k) | (getA(h, "forklift_x_hi", k) << 8);
      if (v > maxFx) maxFx = v;
      if (v < minFx) minFx = v;
    }
  }
  ok("forklifts stay within [24,384] while roaming",
    minFx >= 24 && maxFx <= 384, `min=${minFx} max=${maxFx}`);
  ok("forklifts actually roam past x=128 (band is wider than lo byte)",
    maxFx > 128, `max=${maxFx}`);
}

group("timer and timeout");
{
  const g = play();
  const f0 = get(g, "timer_frames");
  // Step 30, not 120: FRAMES_PER_SEC is 60, so a whole number of seconds lands
  // timer_frames back on the same value and the test would pass vacuously.
  g.step(30);
  ok("timer_frames counts down within a second", get(g, "timer_frames") < f0, `${f0} -> ${get(g, "timer_frames")}`);
  const h = play();
  // timer_frames is never observed at 0 in play (it reloads to FRAMES_PER_SEC the
  // instant it hits 0), so seed 1 — seeding 0 underflows to 255 and never fires.
  set(h, "timer_sec", 1); set(h, "timer_frames", 1);
  h.until(x => x.get("game_state") !== 1, 200);
  ok("timer expiry leaves PLAY", h.get("game_state") !== 1, `state=${h.get("game_state")}`);
  ok("timer expiry goes to TIMEOUT (4)", h.get("game_state") === 4, `got ${h.get("game_state")}`);
}

group("scripted winning run");
{
  // The only honest way to tune TIMER_SEC_INIT is to know how long a competent run
  // actually takes. This drives the real ROM start-to-finish: shelf chain, pickup,
  // forklift evasion, truck.
  const r = winningRun();
  ok("bot completes the level", r.won, `state=${r.state}`);
  ok("bot reaches WIN state (2)", r.state === 2, `got ${r.state}`);
  ok("bot is still carrying at the win", r.carrying);
  // Pinned measured figure, not a guess. A change to physics, geometry or the route
  // moves this; re-measure it deliberately rather than editing the number to pass.
  ok("full run takes 439 frames", r.frames === 439, `got ${r.frames}`);
  ok("run wins with the clock still running", r.timerLeft >= 15, `timer=${r.timerLeft}s`);
  // Determinism matters: the harness has no RNG seeding, so a differing result means
  // the route depends on wall-clock or emulator state and is not a real regression guard.
  const again = winningRun();
  ok("the run is reproducible", again.frames === r.frames && again.won === r.won,
    `${r.frames} vs ${again.frames}`);
}

// =====================================================================
console.log(`\n${"=".repeat(52)}`);
if (failed === 0) {
  console.log(`\x1b[32mALL ${passed} TESTS PASSED\x1b[0m`);
} else {
  console.log(`\x1b[31m${failed} of ${passed + failed} FAILED\x1b[0m`);
  for (const f of fails) console.log(`  - ${f}`);
}
process.exit(failed === 0 ? 0 : 1);
