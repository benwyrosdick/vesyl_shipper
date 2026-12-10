# Headless tests

Runs the real ROM in [jsnes](https://github.com/nesdev/JSNES) under Node and asserts on
zero-page state read straight out of the emulated CPU memory. No emulator install, no
display, no test ROM — `make test` is the whole thing.

```bash
cd tests/headless && npm install   # once
make test                          # from the repo root
```

## Why an emulator and not arithmetic

The numbers that matter in this game are emergent. Gravity, jump velocity and the
sub-pixel accumulators are all fixed-point in 1/16 px units, so a hand-derived jump arc
comes out wrong — the first hand computation said 37px of rise and the emulator says 39.
Trusting the arithmetic here is how you ship a level that cannot be completed.

`run.js` therefore pins the *measured* values. If a constant or a level edit moves one,
the suite goes red.

## Layout

| File | Role |
|------|------|
| `harness.js` | jsnes wrapper: label parsing, `Game` class, input, `boot()` / `play()` |
| `run.js` | the suite; exits non-zero on failure |
| `package.json` | `type: module`, jsnes dependency |

## Reading game state without hard-coded addresses

`harness.js` parses the linker label file (`build/vesyl_shipper.lbl`) so tests look symbols
up by name instead of by address. The `Makefile` builds with `ca65 -g` and `ld65 -Ln`;
debug info does not change the output binary, verified by hash.

```js
g.get("has_package");                       // zero-page byte by label name
g.getS8("vel_y");                           // same, sign-extended (velocities are signed)
g.worldX;                                   // player_x_lo | player_x_hi << 8
g.worldX = 420;                             // setter writes both bytes
g.playerY = 160;
g.hold("RIGHT"); g.release("RIGHT"); g.tap("A"); g.step(10);
g.until(g => g.get("game_state") !== 1);    // step until a predicate holds
```

The Makefile must keep emitting labels — without `-Ln` there are no symbols to resolve.

## Gotchas worth knowing before writing a test

- **`has_package` is cleared the instant B is not held.** A bare store to it is undone on
  the next frame. Hold B first: `g.hold("B"); set(g, "has_package", 1);`
- **`timer_frames` is never observed at 0.** It reloads to `FRAMES_PER_SEC` the moment it
  hits 0, so seeding 0 underflows to 255 and the timeout never fires. Seed 1.
- **Don't step a whole number of seconds** when checking the timer counts down — 120 frames
  is exactly 2s and `timer_frames` returns to its starting value, so the assertion passes
  vacuously. Use 30.
- **`on_ground` is re-derived every frame** by `probe_support` from the feet position.
  Zeroing it does nothing; lift the player instead.
- **`on_ground` can read 1 for one frame while still rising.** `probe_support` runs before
  the jump is applied, so it can latch the surface you just left off. Benign, but it will
  break a loop that waits on `on_ground` to detect landing.
- **The carried box does not update `package_x/y`.** It is drawn as part of the player
  metasprite, so those fields go stale while carrying. Assert on `has_package` instead.
- **PLAT2 lives at world X 320+**, so its hi byte is 1. Use the `worldX` setter rather than
  writing `player_x_lo` directly, or the value silently wraps.
- **Never compare `worldX` with `===` against a walk target.** The player accelerates to
  24/16 px per frame, so it steps over the target and reverses; you then walk back in from
  the wrong side and arrive carrying momentum pointed the *opposite* way to the one you
  asked for. This cost a jump that looked impossible: the route drifted 3px right of where
  it thought it was standing and fell past the shelf. Compare with a tolerance (`tol = 2`).
- **A jump needs A released for one frame before it can be pressed again.** Pressing A on
  consecutive frames leaves `vel_y` clipped by the jump-cut logic, so the player barely
  leaves the ground.
- **The forklift patrol band is 16-bit: [24, 384].** Reading only `forklift_x_lo` and capping
  at `FORKLIFT_MAX_L` = $80 describes a band of [24, 128] that does not exist. This matters
  because the route to the truck crosses the whole band — a side hit calls
  `forklift_knock_package`, which clears `has_package` and the run is unrecoverable.
