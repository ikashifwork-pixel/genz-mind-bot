/**
 * Generates the Genz Mind logo as a PNG (zero dependencies).
 *
 *   node scripts/make-logo.mjs
 *
 * Output: assets/logo-512.png  (BotFather profile photo)
 *         assets/logo-1024.png (store / social preview)
 *
 * Everything is drawn with signed-distance shapes on a float buffer and
 * downsampled, so it stays smooth without any canvas/font dependency.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "assets");

/* ------------------------------------------------------------------ */
/*  tiny raster helpers                                                */
/* ------------------------------------------------------------------ */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, t) => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];

function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  const ax = Math.max(qx, 0);
  const ay = Math.max(qy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy || 1;
  const t = clamp((wx * vx + wy * vy) / len2, 0, 1);
  return Math.hypot(wx - vx * t, wy - vy * t);
}

/* signed distance to a convex polygon (positive outside) */
function sdConvex(px, py, pts) {
  let d = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    const ex = bx - ax;
    const ey = by - ay;
    const nx = ey;
    const ny = -ex;
    const nlen = Math.hypot(nx, ny) || 1;
    const dist = ((px - ax) * nx + (py - ay) * ny) / nlen;
    d = Math.max(d, dist);
  }
  return d;
}

const cover = (d) => clamp(0.5 - d, 0, 1);

function boxBlur(src, size, radius, passes = 3) {
  const tmp = new Float32Array(src.length);
  let a = src;
  let b = tmp;
  const r = Math.max(1, Math.round(radius));
  for (let p = 0; p < passes; p++) {
    /* horizontal */
    for (let y = 0; y < size; y++) {
      const row = y * size;
      let sum = 0;
      for (let x = -r; x <= r; x++) sum += a[row + clamp(x, 0, size - 1)];
      for (let x = 0; x < size; x++) {
        b[row + x] = sum / (r * 2 + 1);
        sum -= a[row + clamp(x - r, 0, size - 1)];
        sum += a[row + clamp(x + r + 1, 0, size - 1)];
      }
    }
    /* vertical */
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let y = -r; y <= r; y++) sum += b[clamp(y, 0, size - 1) * size + x];
      for (let y = 0; y < size; y++) {
        a[y * size + x] = sum / (r * 2 + 1);
        sum -= b[clamp(y - r, 0, size - 1) * size + x];
        sum += b[clamp(y + r + 1, 0, size - 1) * size + x];
      }
    }
  }
  return a;
}

/* ------------------------------------------------------------------ */
/*  renderer                                                           */
/* ------------------------------------------------------------------ */

function render(OUT) {
  const SS = 2;
  const W = OUT * SS;
  const px = new Float32Array(W * W * 3);

  const put = (i, c) => {
    px[i] = c[0];
    px[i + 1] = c[1];
    px[i + 2] = c[2];
  };

  const paintShape = (shape, color, alpha = 1) => {
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const a = shape(x + 0.5, y + 0.5) * alpha;
        if (a <= 0.002) continue;
        const i = (y * W + x) * 3;
        px[i] += (color[0] - px[i]) * a;
        px[i + 1] += (color[1] - px[i + 1]) * a;
        px[i + 2] += (color[2] - px[i + 2]) * a;
      }
    }
  };

  const paintMask = (mask, color, strength) => {
    for (let i = 0, j = 0; i < mask.length; i++, j += 3) {
      const a = mask[i] * strength;
      if (a <= 0.002) continue;
      px[j] += (color[0] - px[j]) * a;
      px[j + 1] += (color[1] - px[j + 1]) * a;
      px[j + 2] += (color[2] - px[j + 2]) * a;
    }
  };

  /* ---- background: warm peach -> lavender ---- */
  const bgA = [255, 226, 213];
  const bgB = [226, 221, 255];
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      const t = clamp(0.52 * (x / W) + 0.48 * (y / W), 0, 1);
      let c = mix(bgA, bgB, t * t * (3 - 2 * t));

      /* soft light from the top */
      const gd = Math.hypot(x - W * 0.5, y - W * 0.1) / (W * 0.85);
      const g = Math.pow(clamp(1 - gd, 0, 1), 2) * 0.5;
      c = mix(c, [255, 255, 255], g);

      put((y * W + x) * 3, c);
    }
  }

  /* ---- ambient colour blobs behind the card ---- */
  const blob = (cx, cy, r) => {
    const m = new Float32Array(W * W);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const d = Math.hypot(x - cx, y - cy) / r;
        m[y * W + x] = clamp(1 - d * d, 0, 1);
      }
    }
    return boxBlur(m, W, 9 * SS, 2);
  };
  paintMask(blob(W * 0.88, W * 0.14, W * 0.3), [150, 240, 226], 0.55);
  paintMask(blob(W * 0.1, W * 0.9, W * 0.32), [255, 186, 178], 0.5);

  /* ---- card geometry (512-space, then scaled) ---- */
  const S = (v) => v * SS;
  const CARD = { cx: S(256), cy: S(250), hw: S(188), hh: S(188), r: S(112) };
  const cardShape = (x, y) =>
    cover(sdRoundRect(x, y, CARD.cx, CARD.cy, CARD.hw, CARD.hh, CARD.r));

  /* drop shadow */
  {
    const m = new Float32Array(W * W);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        m[y * W + x] = cover(
          sdRoundRect(x, y, CARD.cx, CARD.cy + S(18), CARD.hw, CARD.hh, CARD.r)
        );
      }
    }
    paintMask(boxBlur(m, W, S(20), 3), [146, 99, 96], 0.42);
  }

  /* card body with a soft vertical gradient */
  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
      const a = cardShape(x, y);
      if (a <= 0.002) continue;
      const t = clamp((y - (CARD.cy - CARD.hh)) / (CARD.hh * 2), 0, 1);
      const c = mix([255, 255, 255], [255, 240, 234], t * 0.9);
      const i = (y * W + x) * 3;
      px[i] += (c[0] - px[i]) * a;
      px[i + 1] += (c[1] - px[i + 1]) * a;
      px[i + 2] += (c[2] - px[i + 2]) * a;
    }
  }

  /* clay highlight (top-left) + warm shade (bottom-right) inside the card */
  {
    const m = new Float32Array(W * W);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const dx = (x - (CARD.cx - CARD.hw * 0.45)) / (CARD.hw * 0.95);
        const dy = (y - (CARD.cy - CARD.hh * 0.55)) / (CARD.hh * 0.95);
        m[y * W + x] = cardShape(x, y) * clamp(1 - (dx * dx + dy * dy), 0, 1);
      }
    }
    paintMask(boxBlur(m, W, S(10), 2), [255, 255, 255], 0.75);

    const m2 = new Float32Array(W * W);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const dx = (x - (CARD.cx + CARD.hw * 0.55)) / (CARD.hw * 0.8);
        const dy = (y - (CARD.cy + CARD.hh * 0.62)) / (CARD.hh * 0.8);
        m2[y * W + x] = cardShape(x, y) * clamp(1 - (dx * dx + dy * dy), 0, 1);
      }
    }
    paintMask(boxBlur(m2, W, S(12), 2), [255, 205, 194], 0.45);
  }

  /* ---- gradient disc ---- */
  const DISC = { cx: S(256), cy: S(250), r: S(118) };
  const discShape = (x, y) => cover(Math.hypot(x - DISC.cx, y - DISC.cy) - DISC.r);

  {
    const mint = [137, 233, 216];
    const violet = [139, 124, 255];
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const a = discShape(x, y);
        if (a <= 0.002) continue;
        const t = clamp(
          ((x - (DISC.cx - DISC.r)) + (y - (DISC.cy - DISC.r))) / (DISC.r * 4),
          0,
          1
        );
        const c = mix(mint, violet, t * t * (3 - 2 * t));
        const i = (y * W + x) * 3;
        px[i] += (c[0] - px[i]) * a;
        px[i + 1] += (c[1] - px[i + 1]) * a;
        px[i + 2] += (c[2] - px[i + 2]) * a;
      }
    }
  }

  /* inner clay lighting on the disc */
  {
    const m = new Float32Array(W * W);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const dx = (x - (DISC.cx - DISC.r * 0.35)) / (DISC.r * 0.9);
        const dy = (y - (DISC.cy - DISC.r * 0.45)) / (DISC.r * 0.9);
        m[y * W + x] = discShape(x, y) * clamp(1 - (dx * dx + dy * dy), 0, 1);
      }
    }
    paintMask(boxBlur(m, W, S(8), 2), [255, 255, 255], 0.55);

    const m2 = new Float32Array(W * W);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        const dx = (x - (DISC.cx + DISC.r * 0.45)) / (DISC.r * 0.85);
        const dy = (y - (DISC.cy + DISC.r * 0.5)) / (DISC.r * 0.85);
        m2[y * W + x] = discShape(x, y) * clamp(1 - (dx * dx + dy * dy), 0, 1);
      }
    }
    paintMask(boxBlur(m2, W, S(10), 2), [74, 54, 150], 0.35);
  }

  /* ---- trend arrow ---- */
  const R = S(118);
  const P = (ux, uy) => [DISC.cx + ux * R, DISC.cy + uy * R];
  const pts = [P(-0.54, 0.3), P(-0.2, -0.06), P(0.05, 0.2), P(0.5, -0.4)];
  const half = S(11.5);

  const arrowShape = (x, y) => {
    let d = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[i + 1];
      d = Math.min(d, sdSegment(x, y, ax, ay, bx, by) - half);
    }
    /* arrow head at the last point */
    const [ex, ey] = pts[pts.length - 1];
    const [pxx, pyy] = pts[pts.length - 2];
    const dx = ex - pxx;
    const dy = ey - pyy;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    const head = [
      [ex + ux * S(30), ey + uy * S(30)],
      [ex - ux * S(2) + nx * S(21), ey - uy * S(2) + ny * S(21)],
      [ex - ux * S(2) - nx * S(21), ey - uy * S(2) - ny * S(21)],
    ];
    d = Math.min(d, sdConvex(x, y, head));
    return cover(d);
  };

  /* arrow shadow */
  {
    const m = new Float32Array(W * W);
    for (let y = 0; y < W; y++) {
      for (let x = 0; x < W; x++) {
        m[y * W + x] = arrowShape(x, y - S(4));
      }
    }
    paintMask(boxBlur(m, W, S(5), 2), [64, 44, 132], 0.35);
  }

  paintShape(arrowShape, [255, 255, 255], 1);

  /* ---- downsample ---- */
  const out = Buffer.alloc(OUT * OUT * 3);
  for (let y = 0; y < OUT; y++) {
    for (let x = 0; x < OUT; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = ((y * SS + sy) * W + (x * SS + sx)) * 3;
          r += px[i];
          g += px[i + 1];
          b += px[i + 2];
        }
      }
      const n = SS * SS;
      const o = (y * OUT + x) * 3;
      out[o] = Math.round(clamp(r / n, 0, 255));
      out[o + 1] = Math.round(clamp(g / n, 0, 255));
      out[o + 2] = Math.round(clamp(b / n, 0, 255));
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  minimal PNG writer                                                 */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgb, size) {
  const stride = size * 3;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0;
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ */

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const size of [512, 1024]) {
  const file = path.join(OUT_DIR, `logo-${size}.png`);
  fs.writeFileSync(file, encodePng(render(size), size));
  console.log(`wrote ${path.relative(ROOT, file)}`);
}
