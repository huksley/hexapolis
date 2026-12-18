# AGENTS.md — conventions for every agent on Hexapolis

Read this when you start. The plan and contracts are in `PLAN.md`.
The art direction is the skill `.agents/skills/pixel-art-iso/SKILL.md`;
read it before touching anything in `src/render`.

## Rules of the road

- **Branches.** Work on your own branch, pushed as `<your-name>/<topic>`
  (for example `boldcog9/sprites`). Never commit to `main`; the queen
  merges. Rebase on `origin/main` before you report, so the merge is a
  fast-forward in spirit.
- **Files you own.** The brief names the files you own. Do not edit a
  file you do not own; if you need a change there, DM the queen with
  the exact patch and she applies it (or asks the owner).
- **Zero dependencies.** Plain ES modules, Canvas 2D, DOM, WebAudio. No
  npm packages, no image or audio files: everything is drawn or
  synthesised in code. `node_modules` stays empty.
- **Pixel discipline.** 2:1 step lines, 32x16 px ground diamonds,
  whole-pixel coordinates, nearest-neighbour scaling, palette-only
  colours (test enforced, see the skill). No anti-aliasing, no
  gradients, no blur.
- **Sim is pure.** `src/sim` imports nothing from render, ui or audio.
  Shared numbers live in `src/sim/core.js`.
- **Verify before you report.** `npm test` and `npm run smoke` must
  pass. A graphics change needs a saved PNG from `tools/` and a look at
  it (pixel dump) before you say it looks right.
- **No interactive commands.** Servers run in the background with output
  redirected; use port `$PORT` (default 44913) for anything you serve.
- **Report back.** DM the queen with: branch name, what you built, how
  you verified it, and anything the next bee needs to know. Post big
  notes into `docs/` and point to them.

## Commands

    npm run build        # write the built game to dist/
    npm start            # serve dist/ at http://localhost:8080/ (npm start 9000 for another port)
    npm run dev          # serve the source files at http://localhost:8080/, no caching
    npm test             # node --test test/
    npm run smoke        # headless Chrome: boot, drag roads/zones, run 100 days, fail on JS errors

## Layout

    index.html, styles/   shell page and HUD styling
    src/main.js           bootstrap and main loop
    src/sim/              pure simulation (core, city, game, traffic)
    src/render/           draw.js (sprites), scene.js (canvas, camera, input)
    src/ui/hud.js         DOM HUD
    src/audio/audio.js    music and sfx
    test/                 node --test unit tests
    tools/                dev-server.mjs, smoke.mjs and art check scripts
    docs/                 notes and longer specs
