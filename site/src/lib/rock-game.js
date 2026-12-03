// Game played while the proof is being mined: the ground seen from the side, to dig with a pickaxe. Broken blocks
// leave a tunnel, the view follows it down and the ground has no bottom. The proof ends the game: the rock falls
// apart and the month's artwork appears behind it. The visitor may also let the pickaxe dig by itself and watch.
// Nothing is drawn while nothing moves, so the game leaves the processor to the mining threads.
import { t } from "./i18n.js";
import { h } from "./layout.js";

const CELLS = 8; // blocks per side of the view
const SIZE = 16; // pixels per block, before the canvas is scaled up
const WIDTH = CELLS * SIZE;
const BEST_KEY = "artpow-rock-depth";

// Layers of rock met while digging, ten blocks deep each, then again from the first.
const STRATA = [[124, 128, 140], [96, 112, 146], [112, 94, 146], [84, 128, 126], [140, 114, 100], [100, 102, 122]];
const DIRT = [134, 98, 70];
const GRASS = [88, 168, 92];
const CAVE = [22, 23, 32];
const SKY = [30, 34, 66];
const GEMS = [[62, 230, 208], [155, 123, 255]];

// The pickaxe, handle down to the left. o: outline, h/l/d: steel, w/v: wood.
const PICKAXE = [
  ".....oooooo.....",
  "....ohhhhhhoo...",
  "....oooolhhhdo..",
  ".......oolhhdo..",
  "........owhhhdo.",
  ".......owvohhdo.",
  "......owvo.ohdo.",
  ".....owvo..ohdo.",
  "....owvo...ohdo.",
  "...owvo....ohdo.",
  "..owvo......odo.",
  ".owvo.......oo..",
  "owvo............",
  "ovo.............",
  "oo..............",
  "................",
];
const PICKAXE_COLORS = { o: "#1b1d2a", h: "#cfd6e4", l: "#ffffff", d: "#8f98ad", w: "#b07a43", v: "#7a4f28" };
// Where the head strikes, in pixels of the drawing: the pickaxe is placed with this point on the block.
const PICKAXE_TIP = [13.5, 12];
const STRIKE_EVERY = 260; // ms between two strikes, however fast the player taps
const IMPACT_AFTER = 100; // ms from the start of a swing to the blow
const FOUND_STAY = 1200; // ms the artwork is shown in the block it was found in, before the view moves
const FOUND_ZOOM = 2400; // ms the view then takes to zoom in on that block

const rgb = ([r, g, b], k = 1) => `rgb(${Math.min(255, r * k) | 0},${Math.min(255, g * k) | 0},${Math.min(255, b * k) | 0})`;

/** Small seeded generator: a block must look the same every time it is drawn again. */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const AUTO_KEY = "artpow-rock-auto";
const readAuto = () => { try { return localStorage.getItem(AUTO_KEY) === "1"; } catch { return false; } };
const saveAuto = (on) => { try { localStorage.setItem(AUTO_KEY, on ? "1" : "0"); } catch {} };
const readBest = () => { try { return Number(localStorage.getItem(BEST_KEY)) || 0; } catch { return 0; } };
const saveBest = (n) => { try { localStorage.setItem(BEST_KEY, String(n)); } catch {} };

function tile(paint) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  paint(canvas.getContext("2d"));
  return canvas;
}

/** A square of one colour with a grain, as every block and background is made of. */
function grain(ctx, rand, base, k = 1, relief = true) {
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const r = rand();
      let shade = r < 0.14 ? 1.12 : r < 0.3 ? 0.88 : 1;
      if (relief && (x === 0 || y === 0)) shade *= 1.2;
      if (relief && (x === SIZE - 1 || y === SIZE - 1)) shade *= 0.7;
      ctx.fillStyle = rgb(base, k * shade);
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

/**
 * `image` is the URL of the artwork hidden in the rock. Returns the element to show, `reveal()` to end the game on
 * the artwork and `stop()` to end it without.
 */
export function createRockGame({ image, label }) {
  const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const random = seeded((Math.random() * 2 ** 32) >>> 0);

  const canvas = h("canvas", { width: WIDTH, height: WIDTH, tabindex: "0", role: "img", "aria-label": t("mine.game.label") });
  const ctx = canvas.getContext("2d");
  // The pickaxe is an element over the canvas: it follows the pointer and its swing is a CSS animation.
  const pick = h("canvas", { class: "rock-pick", width: PICKAXE[0].length, height: PICKAXE.length, "aria-hidden": "true", hidden: true });
  const pickCtx = pick.getContext("2d");
  PICKAXE.forEach((row, y) => [...row].forEach((c, x) => {
    if (c === ".") return;
    pickCtx.fillStyle = PICKAXE_COLORS[c];
    pickCtx.fillRect(x, y, 1, 1);
  }));
  const artwork = h("img", { class: "artwork", src: image, alt: label, style: "visibility:hidden" });
  // The artwork as found in a block, one block wide, and the layer the view zooms: the rock and that block.
  const nugget = h("img", { class: "rock-nugget", src: image, alt: "", hidden: true });
  const layer = h("div", { class: "rock-layer" }, canvas, nugget);
  const title = h("strong", {}, t("mine.game.title"));
  const hint = h("span", { class: "muted" }, t("mine.game.hint"));
  const scoreText = h("span", { class: "rock-score" });
  // Who digs: the visitor, or the pickaxe by itself for those who would rather watch. Remembered for the next time.
  const playButton = h("button", { type: "button", class: "secondary small", onclick: () => setAuto(false) }, t("mine.game.play"));
  const autoButton = h("button", { type: "button", class: "secondary small", onclick: () => setAuto(true) }, t("mine.game.auto"));
  const modes = h("div", { class: "row scenario-buttons" }, playButton, autoButton);
  const element = h(
    "div",
    { class: "rock-game" },
    h("div", { class: "rock-head" }, h("div", { class: "rock-text" }, title, hint)),
    h("div", { class: "rock-bar" }, modes, scoreText),
    h("div", { class: "rock-stage" }, artwork, layer, pick),
  );
  // Backgrounds: the sky above the ground, and the dark wall left where a block was dug.
  const skyTile = tile((c) => {
    grain(c, seeded(7), SKY, 1, false);
    c.fillStyle = "#fff";
    for (const [x, y] of [[3, 4], [11, 9], [7, 13]]) c.fillRect(x, y, 1, 1);
  });
  const caveTile = tile((c) => grain(c, seeded(11), CAVE, 1, false));

  // "playing", then "armed" when the proof is found while the player digs (the next block broken holds the
  // artwork), then "revealing" (the rock falls apart) or "uncovering" (the artwork grows out of a block), and "done".
  let phase = "playing";
  const digging = () => phase === "playing" || phase === "armed";
  let nextStrike = 0;
  let lastStrike = -Infinity;
  let armedTimer = null;
  let auto = false;
  let autoTimer = null;
  let autoAt = null; // last block dug by the pickaxe on its own: [row, column]
  let autoTarget = null;
  let depth = 0; // deepest row dug, counted from 1
  let gems = 0;
  let best = readBest();
  let particles = [];
  let flashes = []; // blocks lit for an instant by a blow
  let shakeUntil = 0;
  let refused = null; // block that cannot be reached yet, outlined for an instant
  let cursor = null; // block chosen with the keyboard: [row, column]
  let held = null; // point of the view under a pointer kept down: the block there changes when the view moves
  let holdTimer = null;
  let frame = null;
  let camera = -1; // row at the top of the view: one row of sky at the start
  let cameraTarget = -1;
  let gone = new Set(); // places already fallen during the reveal
  let revealOrder = [];
  let revealStart = 0;
  let revealed = 0;

  // The ground: rows are made when the view or the tunnel reaches them. null is a dug block.
  const rows = [];
  function newBlock(row) {
    const r = random();
    const hardShare = Math.min(0.08 + row * 0.012, 0.38);
    const kind = row < 2 ? "dirt" : r < 0.07 ? "gem" : r < 0.07 + hardShare ? "hard" : row < 4 && r > 0.6 ? "dirt" : "rock";
    const hp = { dirt: 2, rock: 3, hard: 6, gem: 4 }[kind];
    const block = { row, kind, hp, maxHp: hp, seed: (random() * 2 ** 32) >>> 0 };
    paint(block);
    return block;
  }
  const rowAt = (row) => {
    while (rows.length <= row) rows.push(Array.from({ length: CELLS }, () => newBlock(rows.length)));
    return rows[row];
  };
  const blockAt = (row, col) => (row < 0 || col < 0 || col >= CELLS ? null : rowAt(row)[col]);
  const isOpen = (row, col) => col >= 0 && col < CELLS && (row < 0 || !rowAt(row)[col]);
  /** A block can be struck from the sky or from a dug block next to it: the tunnel has to lead there. */
  const reachable = (row, col) => isOpen(row - 1, col) || isOpen(row + 1, col) || isOpen(row, col - 1) || isOpen(row, col + 1);

  function colorOf(block) {
    if (block.kind === "dirt") return [DIRT, 1];
    // Hard rock is hardly darker: dark is how the blocks out of reach are told apart. Its studs show what it is.
    return [STRATA[Math.floor(block.row / 10) % STRATA.length], block.kind === "hard" ? 0.88 : 1];
  }

  function paint(block) {
    block.tile = tile((c) => {
      const rand = seeded(block.seed);
      const [base, k] = colorOf(block);
      grain(c, rand, base, k);
      if (block.row === 0) {
        // Grass on the surface.
        for (let x = 0; x < SIZE; x++) {
          c.fillStyle = rgb(GRASS, 0.85 + rand() * 0.3);
          c.fillRect(x, 0, 1, 3 + (rand() < 0.3 ? 1 : 0));
        }
      }
      if (block.kind === "hard") {
        for (const [x, y] of [[3, 3], [11, 3], [3, 11], [11, 11]]) {
          c.fillStyle = rgb(base, k * 0.5);
          c.fillRect(x, y, 2, 2);
          c.fillStyle = rgb(base, k * 1.45);
          c.fillRect(x, y, 1, 1);
        }
      }
      if (block.kind === "gem") {
        for (let i = 0; i < 4; i++) {
          const gem = GEMS[Math.floor(rand() * GEMS.length)];
          const x = 2 + Math.floor(rand() * (SIZE - 6));
          const y = 2 + Math.floor(rand() * (SIZE - 6));
          c.fillStyle = rgb(gem, 0.75);
          c.fillRect(x, y, 3, 3);
          c.fillStyle = rgb(gem);
          c.fillRect(x, y, 2, 2);
          c.fillStyle = "#fff";
          c.fillRect(x, y, 1, 1);
        }
      }
      // Cracks spread from the middle as the block weakens; the same walk every time, only longer.
      const cracks = Math.round((1 - block.hp / block.maxHp) * 42);
      c.fillStyle = "rgba(10, 10, 16, 0.6)";
      let x = SIZE / 2;
      let y = SIZE / 2;
      for (let i = 0; i < cracks; i++) {
        if (i % 14 === 0) { x = SIZE / 2; y = SIZE / 2; }
        x = Math.max(1, Math.min(SIZE - 2, x + Math.round(rand() * 2 - 1)));
        y = Math.max(1, Math.min(SIZE - 2, y + Math.round(rand() * 2 - 1)));
        c.fillRect(x, y, 1, 1);
      }
    });
  }

  function showScore() {
    scoreText.textContent = t("mine.game.score", { depth, gems, best: Math.max(best, depth) });
  }

  const screenY = (row) => Math.round((row - camera) * SIZE);

  function burst(row, col, count, color) {
    if (calm) return;
    const cx = col * SIZE + SIZE / 2;
    const cy = screenY(row) + SIZE / 2;
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 20 + Math.random() * 50;
      particles.push({ x: cx + Math.cos(angle) * 4, y: cy + Math.sin(angle) * 4, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 30, life: 0.25 + Math.random() * 0.25, color });
    }
  }

  /**
   * A block gives way: its pieces fly off and fall, dust rises from the hole, the hole flashes and the view shakes
   * for an instant. Crystals send sparks up as well.
   */
  function shatter(row, col, block) {
    if (calm) return;
    const [base, k] = colorOf(block);
    const cx = col * SIZE + SIZE / 2;
    const cy = screenY(row) + SIZE / 2;
    const add = (count, make) => { for (let i = 0; i < count; i++) particles.push({ max: 1, gravity: 260, size: 2, ...make() }); };
    const around = () => (Math.random() - 0.5) * (SIZE - 4);
    // Pieces of the block, of its own shades, thrown mostly upwards.
    add(16, () => {
      const angle = Math.random() * Math.PI * 2;
      const speed = 25 + Math.random() * 70;
      return { x: cx + around(), y: cy + around(), vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 45, life: 0.45 + Math.random() * 0.45, size: 2 + Math.floor(Math.random() * 3), color: rgb(base, k * (0.7 + Math.random() * 0.55)) };
    });
    // Dust: slow, weightless, fading.
    add(7, () => {
      const life = 0.5 + Math.random() * 0.4;
      return { x: cx + around(), y: cy + around(), vx: (Math.random() - 0.5) * 22, vy: -8 - Math.random() * 16, life, max: life, fade: true, gravity: 0, size: 3, color: rgb(base, k * 1.5) };
    });
    if (block.kind === "gem") {
      add(12, () => {
        const life = 0.6 + Math.random() * 0.5;
        return { x: cx + around(), y: cy + around(), vx: (Math.random() - 0.5) * 60, vy: -40 - Math.random() * 70, life, max: life, fade: true, gravity: 90, size: 1 + Math.floor(Math.random() * 2), color: Math.random() < 0.3 ? "#fff" : rgb(GEMS[Math.floor(Math.random() * GEMS.length)]) };
      });
    }
    flashes.push({ row, col, until: performance.now() + 160, length: 160, strength: 0.75 });
    shakeUntil = performance.now() + 150;
  }

  function dig(row, col) {
    rowAt(row)[col] = null;
    if (row + 1 > depth) {
      depth = row + 1;
      // The view follows the tunnel, keeping a few rows of what was dug above it.
      cameraTarget = Math.max(-1, row - 3);
      rowAt(cameraTarget + CELLS + 1);
      if (calm) camera = cameraTarget;
    }
  }

  /** Puts the pickaxe with its tip on a point of the view (in canvas pixels). */
  function placePick(x, y) {
    const scale = pick.offsetWidth / pick.width || 3;
    pick.style.left = `${(x / WIDTH) * canvas.offsetWidth - PICKAXE_TIP[0] * scale}px`;
    pick.style.top = `${(y / WIDTH) * canvas.offsetHeight - PICKAXE_TIP[1] * scale}px`;
  }

  /**
   * Swings at the block under a point of the view, unless the last swing is not over. `flash` outlines a block
   * that cannot be reached.
   */
  function strike(x, y, flash = true) {
    const now = performance.now();
    if (!digging() || now < nextStrike) return;
    const row = Math.floor(y / SIZE + camera);
    const col = Math.floor(x / SIZE);
    if (!blockAt(row, col)) return;
    if (!reachable(row, col)) {
      if (!flash) return;
      refused = { row, col, until: now + 220 };
      return draw();
    }
    nextStrike = now + STRIKE_EVERY;
    if (!auto) lastStrike = now;
    pick.hidden = false;
    placePick(x, y);
    pick.classList.remove("swing");
    void pick.offsetWidth; // starts the animation again
    pick.classList.add("swing");
    setTimeout(() => impact(row, col), calm ? 0 : IMPACT_AFTER);
  }

  function impact(row, col) {
    const block = blockAt(row, col);
    if (!block || !digging()) return;
    const [base, k] = colorOf(block);
    // Once the proof is found, the block being dug gives way at once: it holds the artwork.
    block.hp = phase === "armed" ? 0 : block.hp - 1;
    if (block.hp > 0) {
      // A blow that does not break: a few chips and the block lights up for an instant.
      burst(row, col, 4, rgb(base, k * 1.15));
      if (!calm) flashes.push({ row, col, until: performance.now() + 90, length: 90, strength: 0.3 });
      paint(block);
    } else {
      if (block.kind === "gem") gems += 1;
      shatter(row, col, block);
      const found = phase === "armed";
      dig(row, col);
      autoAt = [row, col];
      showScore();
      if (found) uncover(row, col);
    }
    draw();
  }

  function draw() {
    if (frame !== null) return;
    frame = requestAnimationFrame(step);
  }

  let last = 0;
  function step(now) {
    frame = null;
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0);
    last = now;

    if (camera !== cameraTarget) {
      camera += (cameraTarget - camera) * Math.min(1, dt * 7);
      if (Math.abs(cameraTarget - camera) < 0.02) camera = cameraTarget;
    }
    if (phase === "revealing") {
      // The rock falls apart place after place, in about a second and a half.
      const due = calm ? revealOrder.length : Math.min(revealOrder.length, Math.floor((now - revealStart) / 20));
      for (; revealed < due; revealed++) {
        const [row, col] = revealOrder[revealed];
        const block = blockAt(row, col);
        if (block) burst(row, col, 4, rgb(...colorOf(block)));
        gone.add(`${row}:${col}`);
      }
    }
    particles = particles.filter((p) => (p.life -= dt) > 0);
    flashes = flashes.filter((f) => f.until > now);
    for (const p of particles) {
      p.vy += (p.gravity ?? 260) * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    if (refused && now > refused.until) refused = null;

    ctx.clearRect(0, 0, WIDTH, WIDTH);
    ctx.save();
    if (now < shakeUntil) ctx.translate(Math.round(Math.random() * 2 - 1), Math.round(Math.random() * 2 - 1));
    for (let row = Math.floor(camera); row <= Math.floor(camera) + CELLS; row++) {
      for (let col = 0; col < CELLS; col++) {
        if (gone.has(`${row}:${col}`)) continue;
        const block = blockAt(row, col);
        ctx.drawImage(row < 0 ? skyTile : block?.tile ?? caveTile, col * SIZE, screenY(row));
        // Blocks the tunnel does not reach yet are darker: the lighter ones are those to strike.
        if (block && !reachable(row, col)) {
          ctx.fillStyle = "rgba(8, 9, 16, 0.58)";
          ctx.fillRect(col * SIZE, screenY(row), SIZE, SIZE);
        }
      }
    }
    // The artwork is found: everything but its block goes dark.
    if (phase === "uncovering") {
      ctx.fillStyle = "rgba(6, 7, 12, 0.3)";
      ctx.fillRect(0, 0, WIDTH, WIDTH);
    }
    for (const f of flashes) {
      ctx.fillStyle = `rgba(255, 255, 255, ${(f.strength * (f.until - now)) / f.length})`;
      ctx.fillRect(f.col * SIZE, screenY(f.row), SIZE, SIZE);
    }
    for (const p of particles) {
      ctx.globalAlpha = p.fade ? Math.max(0, p.life / p.max) : 1;
      ctx.fillStyle = p.color;
      ctx.fillRect(Math.round(p.x), Math.round(p.y), p.size ?? 2, p.size ?? 2);
    }
    ctx.globalAlpha = 1;
    const outline = (row, col, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.strokeRect(col * SIZE + 0.5, screenY(row) + 0.5, SIZE - 1, SIZE - 1);
    };
    if (refused) outline(refused.row, refused.col, "#ff6b6b");
    if (cursor && digging()) outline(cursor[0], cursor[1], "#fff");

    const revealing = phase === "revealing" && revealed < revealOrder.length;
    if (phase === "revealing" && !revealing && !particles.length) finish();
    ctx.restore();
    if (revealing || particles.length || flashes.length || now < shakeUntil || refused || camera !== cameraTarget) draw();
    else last = 0;
  }

  function finish() {
    phase = "done";
    layer.hidden = true;
  }

  /** End of the game, whichever way the artwork comes. */
  function conclude() {
    clearTimeout(armedTimer);
    end();
    phase = "revealing";
    cursor = null;
    pick.hidden = true;
    modes.hidden = true;
    canvas.style.cursor = "auto";
    canvas.removeAttribute("tabindex");
    artwork.style.visibility = "";
    title.textContent = t("mine.game.found");
    hint.textContent = t("mine.game.foundHint");
  }

  /** The player was not digging: the rock falls apart by itself. */
  function crumble() {
    if (!digging()) return;
    conclude();
    camera = cameraTarget;
    for (let row = camera; row < camera + CELLS; row++) for (let col = 0; col < CELLS; col++) revealOrder.push([row, col]);
    revealOrder.sort(() => Math.random() - 0.5);
    revealStart = performance.now();
    draw();
  }

  /**
   * The artwork was in the block just broken. It shows there, as small as the block, while the block sparkles:
   * time to see where it was found. Then the view zooms in on that block until the artwork fills it.
   */
  function uncover(row, col) {
    conclude();
    phase = "uncovering";
    cameraTarget = camera; // the view no longer moves, or the artwork would leave its block
    artwork.style.visibility = "hidden"; // only the one in the block shows, until the zoom ends on it
    const done = () => { artwork.style.visibility = ""; finish(); };
    if (calm) return done();
    const left = (col / CELLS) * 100;
    const top = (screenY(row) / WIDTH) * 100;
    nugget.style.left = `${left}%`;
    nugget.style.top = `${top}%`;
    nugget.hidden = false;
    // Zooming around this point keeps the block in view all along and ends with it over the whole view.
    layer.style.transformOrigin = `${(left * CELLS) / (CELLS - 1)}% ${(top * CELLS) / (CELLS - 1)}%`;
    element.querySelector(".rock-stage").classList.add("rock-zooming");
    const sparkle = setInterval(() => {
      burst(row, col, 5, Math.random() < 0.5 ? rgb(GEMS[0]) : "#fff");
      draw();
    }, 220);
    setTimeout(() => {
      clearInterval(sparkle);
      nugget.classList.add("rock-zoomed");
      layer.style.transition = `transform ${FOUND_ZOOM}ms cubic-bezier(0.5, 0, 0.2, 1)`;
      layer.style.transform = `scale(${CELLS})`;
      setTimeout(done, FOUND_ZOOM + 60);
    }, FOUND_STAY);
  }

  // --- Pointer: a tap strikes once, a finger or a button kept down keeps striking --------------------------------

  const at = (event) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(WIDTH - 1, ((event.clientX - rect.left) / rect.width) * WIDTH)),
      y: Math.max(0, Math.min(WIDTH - 1, ((event.clientY - rect.top) / rect.height) * WIDTH)),
    };
  };
  const release = () => {
    clearInterval(holdTimer);
    holdTimer = null;
    held = null;
  };
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button > 0 || !digging() || auto) return;
    cursor = null;
    held = at(event);
    strike(held.x, held.y);
    clearInterval(holdTimer);
    // The block is looked up again at every strike: the view may have moved under a pointer that did not.
    holdTimer = setInterval(() => held && strike(held.x, held.y, false), 50);
  });
  canvas.addEventListener("pointermove", (event) => {
    const point = at(event);
    if (held) held = point;
    if (!digging() || auto) return;
    pick.hidden = false;
    placePick(point.x, point.y);
  });
  for (const type of ["pointerup", "pointercancel"]) canvas.addEventListener(type, release);
  canvas.addEventListener("pointerleave", (event) => {
    release();
    if (event.pointerType === "mouse" && !auto) pick.hidden = true;
  });
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  // --- Keyboard: arrows choose a block, Space or Enter strikes it ------------------------------------------------

  canvas.addEventListener("keydown", (event) => {
    if (!digging() || auto) return;
    const moves = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
    const top = Math.max(0, Math.ceil(cameraTarget));
    cursor ??= [Math.max(top, depth), start];
    if (moves[event.key]) {
      const [dRow, dCol] = moves[event.key];
      cursor = [Math.max(top, Math.min(top + CELLS - 2, cursor[0] + dRow)), Math.max(0, Math.min(CELLS - 1, cursor[1] + dCol))];
    } else if (event.key === " " || event.key === "Enter") {
      strike(cursor[1] * SIZE + SIZE / 2, screenY(cursor[0]) + SIZE / 2);
    } else {
      return;
    }
    event.preventDefault();
    draw();
  });
  canvas.addEventListener("blur", () => { cursor = null; draw(); });

  // The first block is already dug: it shows what a tunnel looks like and where to go on.
  const start = Math.floor(CELLS / 2);
  rowAt(CELLS + 1);
  rows[0][start] = null;
  depth = 1;
  showScore();
  draw();

  // --- The pickaxe on its own: it goes down, a little to the sides, and to the crystals next to it -------------

  function nextTarget() {
    const [row, col] = autoAt;
    const sides = [[row + 1, col], [row, col - 1], [row, col + 1]].filter(([r, c]) => blockAt(r, c));
    const gem = sides.find(([r, c]) => blockAt(r, c).kind === "gem");
    if (gem) return gem;
    // Mostly down: the sides only now and then, and never where the rock is the hardest.
    const side = sides.filter(([r, c]) => r === row && blockAt(r, c).kind !== "hard");
    return side.length && Math.random() < 0.25 ? side[Math.floor(Math.random() * side.length)] : sides[0];
  }

  function autoStep() {
    if (!digging()) return;
    if (!autoTarget || !blockAt(...autoTarget)) autoTarget = nextTarget();
    const [row, col] = autoTarget;
    // Looked up at every strike, as the view moves while the tunnel goes down.
    strike(col * SIZE + SIZE / 2, (row - camera) * SIZE + SIZE / 2, false);
  }

  function setAuto(on) {
    auto = on;
    saveAuto(on);
    playButton.setAttribute("aria-pressed", String(!on));
    autoButton.setAttribute("aria-pressed", String(on));
    canvas.style.cursor = on ? "default" : "";
    clearInterval(autoTimer);
    release();
    cursor = null;
    autoTarget = null;
    if (on) autoTimer = setInterval(autoStep, 60);
    else pick.hidden = true;
    draw();
  }
  autoAt = [0, start];
  setAuto(readAuto());

  const end = () => {
    clearInterval(autoTimer);
    release();
    if (depth > best) saveBest((best = depth));
  };

  return {
    element,
    /**
     * The proof is found. A player who is digging finds the artwork in the next block broken; otherwise, or after
     * a few seconds without a block broken, the rock falls apart by itself.
     */
    reveal() {
      if (phase !== "playing") return;
      if (!auto && !held && performance.now() - lastStrike > 4000) return crumble();
      phase = "armed";
      armedTimer = setTimeout(crumble, 8000);
    },
    /** Mining stopped without a proof: the game ends there. */
    stop() {
      clearTimeout(armedTimer);
      pick.hidden = true;
      end();
      if (frame !== null) cancelAnimationFrame(frame);
      phase = "done";
    },
  };
}
