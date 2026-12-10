# AGENTS.md

Guidance for AI coding agents working in this repository.

## Project

**VESYL Shipper** — homebrew NES side-scroller in 6502 assembly (cc65). Carry a package
out of a warehouse and hand it to a delivery truck before the clock runs out.

- **Mapper**: NROM-128 (Mapper 0), 16KB PRG, CHR-RAM, **vertical mirroring** (horizontal scroll)
- **Output**: `build/vesyl_shipper.nes`
- **Toolchain**: ca65 / ld65, python3 (iNES header)
- Everything — code, CHR tiles, strings, level geometry — lives in the single file `src/main.s`

## Commands

```bash
make                 # build + symlink into the RetroArch roms dir
make clean && make   # prefer this after large edits
make test            # headless emulator regression suite (jsnes)
```

`ca65` / `ld65` must be on `PATH`. The Makefile parameterizes them, so an out-of-`PATH`
toolchain works without editing anything:

```bash
make CC65=/opt/cc65/bin/ca65 LD65=/opt/cc65/bin/ld65
```

**Heads up**: `make` has a side effect — it writes a symlink at `~/Games/roms/nes/vesyl_shipper.nes`
(overridable via `RA_ROMS`). `make run` launches RetroArch, which is not always installed.

Verify a change by diffing the ROM, not by eyeballing the assembly:

```bash
sha256sum build/vesyl_shipper.nes
```

## Tests

`make test` runs the real ROM headlessly in jsnes under Node and asserts on zero-page state
read straight out of emulated CPU memory. First run needs `cd tests/headless && npm install`.
See `tests/headless/README.md` for the harness API and a list of gotchas that have already
produced wrong test results.

**Prefer measured values over hand-derived ones.** Gravity, jump velocity and the sub-pixel
accumulators are fixed-point in 1/16 px units, and hand arithmetic gets the arcs wrong — the
first hand computation of jump rise was 37px, the emulator says 39. Level geometry built on
reach margins depends on these numbers, so `run.js` pins them and goes red if they move.

No display or GUI emulator is required, and none is guaranteed to be on `PATH`.

### The scripted winning run

`route.js` drives a complete win against the real ROM: the shelf chain up to the package, the
pickup, forklift evasion on the way out, and the truck. It is deterministic — the same ROM and
inputs produce the same 439 frames every boot, and `run.js` pins that figure, so a change to
physics or geometry has to be re-measured deliberately rather than quietly retuned.

Against that run, the level budget breaks down as:

| Leg | Frames | Seconds |
|-----|--------|---------|
| spawn → package in hand | 234 | 3.9 |
| pickup → win | 168 | 2.8 |
| **PLAY total** | **402** | **6.7** |

A clean run spends about **27% of `TIMER_SEC_INIT` = 25** and finishes with 19s on the clock.
That whole margin is fumble budget: three platform hops plus four forklift dodges, with no
recovery allowance. Two things make the last leg harder than it looks — the carrying jump only
rises 32px instead of 39, and the forklifts roam to world X **384** (not 128; the lo-byte bound
`FORKLIFT_MAX_L` is paired with `FORKLIFT_MAX_H = 1`), so the run to the truck crosses live
traffic. A route that ignores them loses the box around x=342 and can never win.

## Game flow

`TITLE` → Start → `PLAY` (25s) → deliver → `WIN`
`PLAY` → timer 0 → `TIMEOUT` (camera pans, truck pulls away) → `FAIL` → Start → `TITLE`

| Control | Action |
|---------|--------|
| Start | Title → play; win/fail → title; play ⇄ pause |
| D-pad L/R | Move |
| B (hold) | Run; also **hold package** when overlapping it (Mario-shell style) |
| B (release) | Drop package (hold **Up** to toss it up + forward) |
| A | Jump (hold longer for a higher arc) |
| Down + A | Drop through a shelf/platform |
| Land on a forklift | Stomp it — **only works while it is carrying the box** |

**Objective**: pick the package up off the high shelf (world X 56), carry it through the
warehouse, exit the door (~world X 400–416), and reach the truck parked just outside
(416–480) while still carrying it and on the ground.

## Layout

| Path | Role |
|------|------|
| `src/main.s` | All code, CHR tiles, strings, level draw |
| `nrom128.cfg` | Memory map |
| `Makefile` | `NAME = vesyl_shipper`; header flags vertical mirror |
| `tools/nes-tile-editor.html` | CHR + palette editor (browser) |
| `tools/nes-sfx-editor.html` | SFX step editor → ca65 (browser) |
| `nes_assembly_guide.md` | NES / 6502 reference |

## Architecture

### States (`game_state`)

- `STATE_TITLE` (0) — box-art sprites, "VESYL SHIPPER", "PRESS START"
- `STATE_PLAY` (1) — side-scroll level
- `STATE_WIN` (2) — "DELIVERED!"
- `STATE_PAUSE` (3) — frozen scene, "PAUSED" as sprites
- `STATE_TIMEOUT` (4) — pan to exit, truck drives away
- `STATE_FAIL` (5) — "TIME UP!"

### Play systems

- **World X**: 16-bit `player_x_lo/hi` (level 512 px = 2 nametables), player clamped to [8, 496]
- **Scroll**: `scroll_lo/hi`, clamped to 256 max; `nmi` writes `PPUCTRL` + `PPUSCROLL`
- **Subpixel motion**: `vel_x` / `vel_y` are signed 1/16 px per frame, accumulated into
  `player_x_sub` / `player_y_sub` and normalized by repeated ±16 loops. The package has
  its own parallel set. Reuse that pattern rather than inventing a new fixed-point scheme.
- **Physics**: `GRAVITY` 0.25 px/f², terminal fall 6 px/f. Walk 24/16, run 42/16.
  Carrying the box lowers jump velocity (`JUMP_V_CARRY` < `JUMP_V`).
- **Collision**: ground at `GROUND_TOP_Y` (176, tile row 22) plus **four** independent
  landable surfaces — `SHELF_HIGH` (y96), `SHELF_MID` (y120), `PLAT1` (y144), `PLAT2` (y152).
  Each has an `x_overlap_*` predicate and a `try_land_*` predicate. `feet_on_any_platform`
  walks all four, so a new surface needs both halves plus a hook in each.
- **Warehouse**: interior from `WH_LEFT` (16) to the exit door at world X 400–416; ceiling
  at y40; doorway open for y ≥ 144. Brick solids and ceiling apply only inside the building.
- **Truck zone**: carrying + on ground + world X in [400, 480) → win
- **Timer**: `TIMER_SEC_INIT` = 25s; timeout pans the camera and drives the truck off screen

### Package ownership model

There is exactly **one** global box (`package_x_*`, `package_y_*`, `package_vel_*`). Who
owns it is encoded implicitly — check in this order:

1. `has_package` — player is carrying it; drawn at the chest, no physics
2. `forklift_has_pkg[i]` — on a forklift's skids; `forklift_sync_package` re-snaps the
   position every frame, and `update_free_package` early-returns
3. otherwise free — full rigid-body sim (friction, gravity, wall bounce, landing)

A forklift refuses a box the player holds, and the player cannot take a box off the skids —
stomping the forklift is the only way to free it. `forklift_try_pickup` calls
`forklift_sync_package` immediately, so the box appears on the skids on the same frame it is
grabbed; `draw_play_sprites` runs after `update_forklifts`, so nothing renders stale.

### Forklift enemies

`NUM_FORKLIFTS` = 2, patrolling the floor between world X 24 and 384 at 1 px/frame.
`forklift_package_seekable` / `forklift_face_package` override the random patrol to hunt a
floor-level box. Side contact knocks the box 36 px away.

**The stomp only works on a forklift that is currently carrying the box** (commit `acf8457`).
An empty forklift can be neither stunned nor damaged — it just overlaps the player harmlessly.
This is deliberate; do not "fix" it.

### Zero page highlights

`game_state`, `pad1` / `pad1_prev` / `pad1_edge`, `scroll_*`, `player_x_*`, `player_y`,
`screen_x`, `vel_y`, `on_ground`, `has_package`, `rng`, `oam_idx`

### CHR tiles

Tiles live under labels in `tiles:` … `tiles_end:` (`sky_tile`, `player_s_*`,
`ground_top_tile`, `ground_fill_tile`, `brick_tile`, `platform_tile`, `package_tiles`,
`title_package_tiles`, `delivery_truck_tiles`, `forklift_tiles`, `font_space`, `font_digits`).

Indices are derived as `(label - tiles) / 16` (`T_SKY`, `T_GROUND_TOP`, `T_PACKAGE`,
`T_DELIVERY_TRUCK`, `T_FORKLIFT`, `T_FONT`, …). **Prefer those symbols over hard-coded tile
numbers** — inserting or reordering a tile set keeps every derived index correct.

`T_FONT` = 76, so font-relative: `+0` = space, `+1` = A … `+26` = Z, `+27` = `!`, `+28` = `'`.
`T_DIGIT0` = 105, so `T_DIGIT0 + 0..9` = timer digits and tile 114 is the last one defined.
Strings are font-relative indices ending in `$FF`.

### Metasprite format

Y-off, X-off, tile, attr; terminator `$80`. Drawn at `player_y` / `screen_x`.
`$80` is reserved as the list terminator, so it is not a valid Y-offset.

## Conventions

- Change scroll / `PPUCTRL` nametable bits only in a way `nmi` applies every frame
  (`nmi` reads `ppuctrl_nt`, it does not compute it)
- **Keep `oam_shadow` first in BSS.** `nrom128.cfg` pins the BSS segment to `$0200` and
  `nmi` hardcodes `lda #$02 / sta OAMDMA`. A `.assert` enforces this at link time, so a
  violation is a build error rather than silent garbage DMA.
- The `nmi` handler never writes `PPUADDR` / `PPUDATA`, which is why level-build code can
  run with NMI enabled without clobbering the `$2006` latch. Preserve that if you touch `nmi`.
- Keep `rng` non-zero. `reset` clears all RAM to `$00`, and a Galois LFSR stuck at 0 stays
  stuck; `enter_play` reseeds it and `rand8` also guards against 0.
- Prefer `make clean && make` after large edits
- iNES header must keep **vertical mirroring** (`flags6` bit 0 = 1) for dual-nametable
  horizontal scroll
- Headroom: CODE ends near `$DD5B`, so ~8.8KB of the 16KB PRG is free. CHR is the tighter
  budget — the tile table is 115 tiles / 1840 bytes, occupying `$0000`–`$072F`, which leaves
  ~141 tiles on a typical 4KB CHR-RAM board. The tile table is one contiguous block, so
  adding tiles extends it; check `T_DIGIT0 + 9` (= 114) is still the last index before adding.

## Sound

- APU init: `init_apu` (pulse1 + noise)
- Queue: `lda #SFX_*; jsr play_sfx` — interrupts whatever is playing
- Per frame: `update_sfx` from the main loop
- Sequences in RODATA (`sfx_jump`, `sfx_pickup`, `sfx_drop`, `sfx_win`, …) via `sfx_table`
- IDs: `SFX_JUMP` `SFX_PICKUP` `SFX_DROP` `SFX_WIN` `SFX_TIMEOUT` `SFX_HIT`
- Each step is `type, …, duration` terminated by `$FF`; type 0 = pulse1, type 1 = noise

## Out of scope (v1)

Multi-level, vertical scroll, mapper upgrades, full music engine.