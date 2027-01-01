# Aurora Curling Club — 8 ends · 3 AI rivals · live shot-rock tracker · 6 training challenges · local 2P

[![make.fun · best-curling-game-20261228-2125](https://make.fun/badge/best-curling-game-20261228-2125.svg)](https://make.fun/bounty/best-curling-game-20261228-2125?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)
[![rank](https://make.fun/badge/best-curling-game-20261228-2125/WyxVico/aurora-curling-club/rank.svg)](https://make.fun/bounty/best-curling-game-20261228-2125/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)
[![reward](https://make.fun/badge/best-curling-game-20261228-2125/WyxVico/aurora-curling-club/reward.svg)](https://make.fun/bounty/best-curling-game-20261228-2125?utm_source=github&utm_medium=readme&utm_campaign=best-curling-game-20261228-2125)

An original top-down curling game that plays offline in a desktop browser from
static files. Win an **8-end tournament** against a **3-rival AI ladder** —
League rookie Milo Frost, semi-final skip Sana Glacier, and reigning champion
Viktor Aurora — with **8 stones per team every end** (16 deliveries), or play
**local 2P** red-vs-yellow on one keyboard, or sharpen up in **6 training
challenges** (button draw, guard wall, takeout, freeze, double takeout, the
long curl).

- **Live shot-rock tracker**: the moment a stone is away, a big-readout panel
  tracks it in real time — speed (m/s), distance to the button, live shot
  status (projected shot rock / guard / through the house…) — with the
  projected trajectory and predicted stop drawn on the ice, updating as you
  sweep
- **Three-stage delivery**: aim the line with the mouse (dotted curl preview),
  lock the weight on a power bar marked GUARD / DRAW / TAKEOUT, then pick your
  curl — ↺ up, straight, or ↻ down
- **Sweeping**: hold Space or wiggle the mouse to brush the ice in front of
  your stone — friction drops, the stone carries further, and the swept trail
  shows on the sheet
- **Real rules**: friction + rotation curl that bites as the stone slows,
  elastic stone-on-stone collisions, hog-line violations, the **free guard
  zone** (early guards can't be removed — violation restores the guard),
  **hammer** rotation, blank ends, extra end if tied after 8
- **AI skips** that call draws, guards and takeouts based on the house, with
  accuracy scaling up the ladder
- Full scoreboard after every end, stones-remaining pips, champion screen with
  confetti, synthesized WebAudio (slide, granite clack, scoring chime; M mutes)

Controls: mouse aim · click / Space ×3 (line → power → curl) · A/S/D curl ·
hold Space or wiggle mouse to sweep · P pause · Esc menu · M mute.
Open `game/index.html` via any static server (`node serve.ts`).

Source layout: `game/index.html` + `game/src/main.js` (sheet physics, AI,
rendering, audio). MIT licensed. Built for the make.fun curling game bounty.
