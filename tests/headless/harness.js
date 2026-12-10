// Headless NES test harness for vesyl-shipper.
//
// jsnes gives us a cycle-accurate-enough CPU plus a full 64KB memory array, so
// we can drive the controller and then read the game's zero-page symbols
// directly instead of trying to interpret rendered pixels. That makes these
// tests assert on game logic: "did the player reach the truck", "is has_package
// still 1", "did the timer tick down".
//
// Symbol addresses come from the VICE label file the Makefile emits
// (build/vesyl_shipper.lbl), so they cannot drift from the source.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NES, Controller } from "jsnes";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "../..");
export const ROM_PATH = resolve(ROOT, "build/vesyl_shipper.nes");
export const LABEL_PATH = resolve(ROOT, "build/vesyl_shipper.lbl");

// Button names -> jsnes Controller constants.
export const BTN = {
  A: Controller.BUTTON_A,
  B: Controller.BUTTON_B,
  SELECT: Controller.BUTTON_SELECT,
  START: Controller.BUTTON_START,
  UP: Controller.BUTTON_UP,
  DOWN: Controller.BUTTON_DOWN,
  LEFT: Controller.BUTTON_LEFT,
  RIGHT: Controller.BUTTON_RIGHT,
};

/** Parse a VICE label file into { name: address }. Names lose their leading dot. */
export function parseLabels(text) {
  const out = new Map();
  for (const line of text.split("\n")) {
    // Format: "al 00001A .has_package"
    const m = line.match(/^(\w+)\s+([0-9a-fA-F]{4,8})\s+\.?(\S+)\s*$/);
    if (!m) continue;
    out.set(m[3], parseInt(m[2], 16));
  }
  return out;
}

export class Game {
  constructor({ romPath = ROM_PATH, labelPath = LABEL_PATH } = {}) {
    this.nes = new NES();
    this.nes.loadROM(new Uint8Array(readFileSync(romPath)));
    this.labels = parseLabels(readFileSync(labelPath, "utf8"));
    this.mem = this.nes.cpu.mem; // 64KB, live view into CPU memory
    this._held = new Set();
    this.frameCount = 0;
  }

  /** Address of a named symbol, or null if the build has no such symbol. */
  addr(name) {
    return this.labels.has(name) ? this.labels.get(name) : null;
  }

  /** Read a named symbol as a byte. Throws if the symbol is unknown. */
  get(name) {
    const a = this.addr(name);
    if (a === null) throw new Error(`no such symbol in label file: ${name}`);
    return this.mem[a];
  }

  /** Read a named symbol, returning null instead of throwing. */
  tryGet(name) {
    return this.addr(name) === null ? null : this.mem[this.labels.get(name)];
  }

  /** Signed 8-bit view of a symbol (velocities are stored signed). */
  getS8(name) {
    const v = this.get(name);
    return v > 127 ? v - 256 : v;
  }

  /** 16-bit world X built from the lo/hi byte pair. */
  get worldX() {
    return this.get("player_x_lo") | (this.get("player_x_hi") << 8);
  }

  set worldX(v) {
    this.mem[this.labels.get("player_x_lo")] = v & 0xff;
    this.mem[this.labels.get("player_x_hi")] = (v >> 8) & 0xff;
  }

  set playerY(v) {
    this.mem[this.labels.get("player_y")] = v & 0xff;
  }

  get playerY() {
    return this.get("player_y");
  }

  // ---- input ----

  hold(name) {
    const b = BTN[name];
    if (b === undefined) throw new Error(`unknown button: ${name}`);
    if (!this._held.has(b)) {
      this._held.add(b);
      this.nes.buttonDown(1, b);
    }
  }

  release(name) {
    const b = BTN[name];
    if (b === undefined) throw new Error(`unknown button: ${name}`);
    if (this._held.has(b)) {
      this._held.delete(b);
      this.nes.buttonUp(1, b);
    }
  }

  /** Is this button currently held? Needed for edge-sensitive input (jump). */
  isDown(name) {
    const b = BTN[name];
    if (b === undefined) throw new Error(`unknown button: ${name}`);
    return this._held.has(b);
  }

  releaseAll() {
    // _held stores button numbers, not names — go straight to jsnes.
    for (const b of [...this._held]) {
      this._held.delete(b);
      this.nes.buttonUp(1, b);
    }
  }

  /** Press for `n` frames (default 1) then release — an edge, not a hold. */
  tap(name, n = 1) {
    this.hold(name);
    this.step(n);
    this.release(name);
    this.step(1);
  }

  // ---- time ----

  /** Advance n frames. */
  step(n = 1) {
    for (let i = 0; i < n; i++) {
      this.nes.frame();
      this.frameCount++;
    }
    return this;
  }

  /** Step until `pred(this)` is true, or `maxFrames` elapse. Returns frames used. */
  until(pred, maxFrames = 600) {
    for (let i = 0; i < maxFrames; i++) {
      if (pred(this)) return i;
      this.step(1);
    }
    return -1;
  }

  reset() {
    this.nes.reset();
    this.mem = this.nes.cpu.mem;
    this._held.clear();
    this.frameCount = 0;
    return this;
  }
}

/** Boot a fresh game and let it settle into the title screen. */
export function boot(opts = {}) {
  const g = new Game(opts);
  g.step(30);
  return g;
}

/** Boot and press Start to reach STATE_PLAY. Throws if that doesn't happen. */
export function play(opts = {}) {
  const g = boot(opts);
  g.tap("START");
  g.step(5);
  if (g.get("game_state") !== 1) {
    throw new Error(`Start did not reach PLAY (game_state=${g.get("game_state")})`);
  }
  return g;
}