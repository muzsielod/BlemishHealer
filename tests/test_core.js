"use strict";

const assert = require("assert");
const Core = require("../core.js");

function solidRgb(width, height, rgb) {
  const out = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    out[i * 3] = rgb[0];
    out[i * 3 + 1] = rgb[1];
    out[i * 3 + 2] = rgb[2];
  }
  return out;
}

assert.strictEqual(Core.thresholdFor(0), 12);
assert(Math.abs(Core.thresholdFor(100) - 2.2) < 1e-9);
assert(Core.thresholdFor(80) < Core.thresholdFor(20));

// Semantic masks preserve face skin separately from body skin and exclude hair/clothing/accessories.
const categoryLabels = Uint8Array.from([
  0, 1, 2, 3,
  5, 4, 3, 2
]);
const faceMask = Core.semanticAreaMask(categoryLabels, 4, 2, 8, 4, "face");
const faceSkinMask = Core.semanticAreaMask(categoryLabels, 4, 2, 8, 4, "face-skin");
assert.strictEqual(faceMask.facePixels, 8, "all face-skin pixels should be counted");
assert.strictEqual(faceMask.skinPixels, 16, "face and body skin pixels should be counted");
assert.strictEqual(faceMask.mask.reduce((n, v) => n + (v ? 1 : 0), 0), 8, "Face only should include only class 3");
assert.strictEqual(faceSkinMask.mask.reduce((n, v) => n + (v ? 1 : 0), 0), 16, "Face + skin should include classes 2 and 3");
assert.throws(() => Core.semanticAreaMask(categoryLabels, 4, 2, 8, 4, "whole"), /Unknown semantic/);
const noFace = Core.semanticAreaMask(new Uint8Array(4 * 2), 4, 2, 8, 4, "face");
assert.strictEqual(noFace.facePixels, 0, "no-face input must remain an empty mask");
const bodyOnly = Core.semanticAreaMask(new Uint8Array(8).fill(2), 4, 2, 8, 4, "face-skin");
assert.strictEqual(bodyOnly.facePixels, 0, "body-only photos may have no face class");
assert.strictEqual(bodyOnly.skinPixels, 32, "face + skin mode should still select visible body skin without a face");

// Detection must not find blemishes outside the supplied semantic region.
const areaW = 96, areaH = 80;
const areaRgb = solidRgb(areaW, areaH, [190, 140, 120]);
for (const cx of [24, 72]) {
  for (let y = 0; y < areaH; y++) {
    for (let x = 0; x < areaW; x++) {
      const dx = x - cx, dy = y - 40;
      if (dx * dx + dy * dy <= 10) {
        const q = (y * areaW + x) * 3;
        areaRgb[q] = 205; areaRgb[q + 1] = 112; areaRgb[q + 2] = 104;
      }
    }
  }
}
const leftOnly = new Uint8Array(areaW * areaH);
for (let y = 0; y < areaH; y++) for (let x = 0; x < 48; x++) leftOnly[y * areaW + x] = 255;
const areaDetection = Core.detect(areaRgb, areaW, areaH, {
  sens: 65, maxSize: 24, autoSkin: false, areaMask: leftOnly
});
assert(areaDetection.spots.length > 0, "a blemish inside the selected area should remain detectable");
assert(areaDetection.spots.every((spot) => spot.x1 < 48), "blemishes outside the selected area must be excluded");
assert.strictEqual(Core.chooseScale(100, 100, 24), 1);
assert.throws(() => Core.chooseScale(0, 100, 24), /positive/);
assert.throws(() => Core.detect(new Uint8Array(3), 2, 2, { maxSize: 12 }), /exactly width/);
assert.throws(() => Core.detect(new Uint8Array(12), 2, 2, { maxSize: 0 }), /greater than zero/);
assert.throws(() => Core.detect(new Uint8Array(12), 2, 2, { maxSize: 12, selMask: new Uint8Array(3) }), /Selection mask/);

const smallW = 96, smallH = 80;
const flat = solidRgb(smallW, smallH, [190, 140, 120]);
const flatDetection = Core.detect(flat, smallW, smallH, {
  sens: 50, maxSize: 24, autoSkin: false
});
assert.strictEqual(flatDetection.spots.length, 0, "a uniform image should not produce blemishes");
assert.strictEqual(flatDetection.w, smallW);
assert.strictEqual(flatDetection.h, smallH);

// Odd dimensions force a 2x reduction. The last partial tile must be sampled, not silently dropped.
const edgeW = 1733, edgeH = 1733;
const edgeRgb = solidRgb(edgeW, edgeH, [190, 140, 120]);
const last = (edgeW * edgeH - 1) * 3;
edgeRgb[last] = 30;
edgeRgb[last + 1] = 55;
edgeRgb[last + 2] = 220;
const edgeDetection = Core.detect(edgeRgb, edgeW, edgeH, {
  sens: 50, maxSize: 48, autoSkin: true
});
assert.strictEqual(edgeDetection.f, 2);
assert.strictEqual(edgeDetection.w, Math.ceil(edgeW / edgeDetection.f));
assert.strictEqual(edgeDetection.h, Math.ceil(edgeH / edgeDetection.f));
assert.strictEqual(
  edgeDetection.skin[edgeDetection.skin.length - 1],
  0,
  "the bottom-right partial tile must use the actual edge pixel"
);


// A compact, distinctly red/dark mark on otherwise uniform skin should remain detectable.
const spotW = 96, spotH = 80;
const spotRgb = solidRgb(spotW, spotH, [190, 140, 120]);
for (let y = 0; y < spotH; y++) {
  for (let x = 0; x < spotW; x++) {
    const dx = x - 48, dy = y - 40;
    if (dx * dx + dy * dy <= 10) {
      const i = (y * spotW + x) * 3;
      spotRgb[i] = 205;
      spotRgb[i + 1] = 112;
      spotRgb[i + 2] = 104;
    }
  }
}
const spotDetection = Core.detect(spotRgb, spotW, spotH, {
  sens: 65, maxSize: 24, autoSkin: false, avoidShadows: true
});
assert(spotDetection.spots.length > 0, "a compact red/dark blemish on uniform skin should be detected");

// A gentle illumination ramp is not a blemish: detection should not chase broad tonal drift.
const rampW = 180, rampH = 150;
const rampRgb = new Uint8Array(rampW * rampH * 3);
for (let y = 0; y < rampH; y++) {
  for (let x = 0; x < rampW; x++) {
    const factor = 0.94 + 0.12 * x / (rampW - 1);
    const i = (y * rampW + x) * 3;
    rampRgb[i] = Math.round(190 * factor);
    rampRgb[i + 1] = Math.round(140 * factor);
    rampRgb[i + 2] = Math.round(120 * factor);
  }
}
const rampDetection = Core.detect(rampRgb, rampW, rampH, {
  sens: 65, maxSize: 32, autoSkin: false, avoidShadows: true
});
assert.strictEqual(rampDetection.spots.length, 0, "a smooth illumination ramp should not produce retouch candidates");

// Broad, low-chroma shading should be protected from automatic retouching.
// This simulates a soft cast shadow: all RGB channels darken together, so hue stays nearly constant.
const shadowW = 180, shadowH = 150;
const shadowRgb = solidRgb(shadowW, shadowH, [190, 140, 120]);
for (let y = 0; y < shadowH; y++) {
  for (let x = 0; x < shadowW; x++) {
    const dx = (x - 90) / 10;
    const dy = (y - 75) / 5;
    const amount = 0.20 * Math.exp(-0.5 * (dx * dx + dy * dy));
    const i = (y * shadowW + x) * 3;
    shadowRgb[i] = Math.round(shadowRgb[i] * (1 - amount));
    shadowRgb[i + 1] = Math.round(shadowRgb[i + 1] * (1 - amount));
    shadowRgb[i + 2] = Math.round(shadowRgb[i + 2] * (1 - amount));
  }
}
const shadowDebug = [];
const shadowDetection = Core.detect(shadowRgb, shadowW, shadowH, {
  sens: 65, maxSize: 32, autoSkin: true, avoidShadows: true, debug: shadowDebug
});
assert(
  shadowDebug.some((item) => item.why === "softShadow") || shadowDetection.stats.softShadow > 0,
  "a broad, low-chroma cast shadow should be rejected as a soft shadow"
);
assert.strictEqual(shadowDetection.spots.length, 0, "a broad soft shadow should not become a retouch candidate");

// Turning the guard off restores the original detection behaviour for advanced/manual workflows.
const unfilteredShadow = Core.detect(shadowRgb, shadowW, shadowH, {
  sens: 65, maxSize: 32, autoSkin: true, avoidShadows: false
});
assert(
  shadowDetection.stats.softShadow >= unfilteredShadow.stats.softShadow,
  "shadow filtering should count the suppressed shadow region"
);

const previewDet = {
  f: 1, W: 11, H: 11, w: 11, h: 11, grow: 2,
  spots: [{ x0: 5, y0: 5, x1: 5, y1: 5, start: 0, end: 1 }],
  queue: Int32Array.from([5 * 11 + 5]),
  areaMask: new Uint8Array(11 * 11)
};
previewDet.areaMask[5 * 11 + 5] = 255;
const preview = Core.preview(previewDet, {});
assert.strictEqual(preview.count, 1);
assert(preview.rgba instanceof Uint8Array);
let previewAlpha = 0;
for (let i = 3; i < preview.rgba.length; i += 4) previewAlpha = Math.max(previewAlpha, preview.rgba[i]);
assert(previewAlpha > 0, "preview should paint a visible overlay");
let previewVisiblePixels = 0;
for (let i = 3; i < preview.rgba.length; i += 4) if (preview.rgba[i]) previewVisiblePixels++;
assert.strictEqual(previewVisiblePixels, 1, "preview must be clipped to the selected semantic area pixel");

(async function testGradientAwareDonorSelection() {
  const W = 128, H = 128, cx = 64, cy = 64;
  const rgb = solidRgb(W, H, [190, 140, 120]);
  const skin = new Uint8Array(W * H);
  function paintDisk(px, py, radius, kind) {
    for (let y = Math.max(0, py - radius); y <= Math.min(H - 1, py + radius); y++) {
      for (let x = Math.max(0, px - radius); x <= Math.min(W - 1, px + radius); x++) {
        const dx = x - px, dy = y - py;
        if (dx * dx + dy * dy > radius * radius) continue;
        skin[y * W + x] = 1;
        const slope = kind === "opposite" ? -1 : 1;
        const base = kind === "offset" ? 4 : 0;
        const q = (y * W + x) * 3;
        const light = slope * dx * 0.7 + base;
        rgb[q] = Math.round(190 + light);
        rgb[q + 1] = Math.round(140 + light * 0.72);
        rgb[q + 2] = Math.round(120 + light * 0.48);
      }
    }
  }
  // The target has a left-to-right light falloff. Two isolated donor zones are available:
  // one with the same gradient and one with the opposite gradient.
  paintDisk(cx, cy, 10, "target");
  paintDisk(cx + 19, cy, 9, "target");
  paintDisk(cx, cy + 19, 9, "opposite");
  const spotIndex = cy * W + cx;
  rgb[spotIndex * 3] = 220;
  rgb[spotIndex * 3 + 1] = 70;
  rgb[spotIndex * 3 + 2] = 75;
  const spotMap = new Int32Array(W * H);
  spotMap[spotIndex] = 1;
  const outputArea = new Uint8Array(W * H);
  outputArea.fill(255);
  outputArea[cy * W + cx + 1] = 0;
  const det = {
    f: 1, W, H, w: W, h: H, n: W * H, grow: 2, areaMask: outputArea,
    spots: [{ x0: cx, y0: cy, x1: cx, y1: cy, start: 0, end: 1 }],
    queue: Int32Array.from([spotIndex]), spotMap, skin,
    protD: new Uint8Array(W * H), hairD: new Uint8Array(W * H),
    rough: new Uint8Array(W * H)
  };
  const donors = [];
  const healed = await Core.heal(rgb, W, H, det, {}, {
    donor: (candidate) => donors.push(candidate)
  });
  assert.strictEqual(healed.count, 1, "the synthetic blemish should be healed");
  assert.strictEqual(donors.length, 1, "the donor search should report one selected patch");
  const forbiddenOffset = ((cy - healed.y) * healed.w + (cx + 1 - healed.x)) * 4 + 3;
  const targetOffset = ((cy - healed.y) * healed.w + (cx - healed.x)) * 4 + 3;
  assert.strictEqual(healed.rgba[forbiddenOffset], 0, "healing output must not paint outside the semantic area mask");
  assert(healed.rgba[targetOffset] > 0, "healing should still paint inside the semantic area mask");
  assert.deepStrictEqual(
    [donors[0].dx, donors[0].dy],
    [19, 0],
    "donor selection should prefer the patch with matching local illumination gradient"
  );

  const empty = await Core.heal(new Uint8Array(10 * 10 * 3), 10, 10, {
    f: 1, w: 10, h: 10, W: 10, H: 10, grow: 2, spots: []
  });
  assert.strictEqual(empty.count, 0);
  assert.strictEqual(empty.w, 0);
  console.log("Blemish Healer core tests passed.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
