// Pure pixel math over { data: Uint8ClampedArray, width, height } RGBA images; no DOM.

// Pixels below this alpha on both sides are skipped, not compared.
const TRANSPARENT_ALPHA_THRESHOLD = 8;

/** Tile width×height into cols×rows rects, row-major, with no gaps or overlaps. */
export function cellRects(width, height, cols, rows) {
  const rects = [];
  for (let row = 0; row < rows; row++) {
    const y = Math.floor((row * height) / rows);
    const y2 = Math.floor(((row + 1) * height) / rows);
    for (let col = 0; col < cols; col++) {
      const x = Math.floor((col * width) / cols);
      const x2 = Math.floor(((col + 1) * width) / cols);
      rects.push({ x, y, w: x2 - x, h: y2 - y });
    }
  }
  return rects;
}

/** 0..765 delta of the RGBA pixels at index i: max(premultiplied RGB distance, 3 × alpha distance). */
export function pixelDelta(a, b, i) {
  const aA = a[i + 3],
    bA = b[i + 3];
  const rgb = (ka, kb) =>
    Math.abs(a[i] * ka - b[i] * kb) +
    Math.abs(a[i + 1] * ka - b[i + 1] * kb) +
    Math.abs(a[i + 2] * ka - b[i + 2] * kb);
  if (aA === 255 && bA === 255) return rgb(1, 1);
  return Math.round(Math.max(rgb(aA / 255, bA / 255), 3 * Math.abs(aA - bA)));
}

/** pixelDelta over a rect: mean, max, integer sum, compared-pixel count and fraction, first worst pixel. */
export function regionDelta(a, b, rect) {
  const { x, y, w, h } = rect;
  const width = a.width;
  let sum = 0,
    n = 0,
    maxDelta = 0,
    total = 0,
    worstX = 0,
    worstY = 0;
  for (let j = 0; j < h; j++) {
    const py = y + j;
    for (let i = 0; i < w; i++) {
      const px = x + i;
      const idx = (py * width + px) * 4;
      total++;
      const aA = a.data[idx + 3],
        bA = b.data[idx + 3];
      if (aA < TRANSPARENT_ALPHA_THRESHOLD && bA < TRANSPARENT_ALPHA_THRESHOLD)
        continue;
      const d = pixelDelta(a.data, b.data, idx);
      sum += d;
      n++;
      if (d > maxDelta) {
        maxDelta = d;
        worstX = px;
        worstY = py;
      }
    }
  }
  return {
    meanDelta: n ? sum / n : 0,
    maxDelta,
    coverage: total ? n / total : 0,
    sum,
    samples: n,
    worstPx: maxDelta > 0 ? [worstX, worstY] : null,
  };
}

/** Copy of the rect's RGBA pixels, row-major. */
export function cropData(img, rect) {
  const { x, y, w, h } = rect;
  const out = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) {
    const s = ((y + j) * img.width + x) * 4;
    out.set(img.data.subarray(s, s + w * 4), j * w * 4);
  }
  return out;
}

/** Opaque red heatmap of two same-size RGBA buffers: red = pixelDelta / 3 × amp. */
export function heatmap(a, b, amp = 8) {
  const heat = new Uint8ClampedArray(a.length);
  for (let i = 0; i < a.length; i += 4) {
    heat[i] = Math.min(255, (pixelDelta(a, b, i) * amp) / 3);
    heat[i + 3] = 255;
  }
  return heat;
}

/** 64-bit average hash of a rect's 8x8 luminance over mid-gray; BigInt, MSB = top-left. */
export function aHash(img, rect) {
  const { x, y, w, h } = rect;
  const width = img.width;
  const N = 8;
  const gray = new Array(N * N).fill(0);
  for (let gy = 0; gy < N; gy++) {
    const y0 = y + Math.floor((gy * h) / N);
    const y1 = Math.max(y0 + 1, y + Math.floor(((gy + 1) * h) / N));
    for (let gx = 0; gx < N; gx++) {
      const x0 = x + Math.floor((gx * w) / N);
      const x1 = Math.max(x0 + 1, x + Math.floor(((gx + 1) * w) / N));
      let sum = 0,
        count = 0;
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const idx = (py * width + px) * 4;
          const alpha = img.data[idx + 3] / 255;
          const lum =
            img.data[idx] * 0.299 +
            img.data[idx + 1] * 0.587 +
            img.data[idx + 2] * 0.114;
          // NOTE: mid-gray ink on transparency is invisible to the hash; regionDelta covers it.
          sum += lum * alpha + 128 * (1 - alpha);
          count++;
        }
      }
      gray[gy * N + gx] = count ? sum / count : 0;
    }
  }
  const mean = gray.reduce((s, v) => s + v, 0) / (N * N);
  let hash = 0n;
  for (let i = 0; i < N * N; i++) {
    hash = (hash << 1n) | (gray[i] >= mean ? 1n : 0n);
  }
  return hash;
}

/** Bit distance (0-64) between two aHash values. */
export function hamming(h1, h2) {
  let x = h1 ^ h2;
  let count = 0;
  while (x > 0n) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

/** Per-cell delta + aHash distance, sorted worst-first by hashDist then meanDelta. */
export function gridDiff(a, b, cols = 8, rows = 8) {
  const rects = cellRects(a.width, a.height, cols, rows);
  // Cells tile the image, so their integer sums and counts give the exact whole-image mean.
  let sum = 0,
    samples = 0,
    max = 0;
  const cells = rects.map((rect, i) => {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const rd = regionDelta(a, b, rect);
    const { meanDelta, maxDelta, coverage } = rd;
    sum += rd.sum;
    samples += rd.samples;
    if (maxDelta > max) max = maxDelta;
    const hashDist = hamming(aHash(a, rect), aHash(b, rect));
    return {
      col,
      row,
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      meanDelta,
      maxDelta,
      coverage,
      hashDist,
    };
  });
  cells.sort((p, q) => q.hashDist - p.hashDist || q.meanDelta - p.meanDelta);
  return { cells, meanDelta: samples ? sum / samples : 0, maxDelta: max };
}
