"use strict";
/*
 * Blemish Healer - core image processing. No AI, no network: classic image processing only.
 * Pure JavaScript with no Photoshop APIs, so it can be unit-tested in plain Node.
 *
 *  detect()  skin map -> local skin-tone background -> "redder / darker than its surroundings" signal
 *            -> hysteresis threshold -> blobs -> size / shape / context filters (+ protected marks)
 *  heal()    per blob: find the best-matching clean skin patch nearby (the donor) and clone it in with
 *            Poisson-style edge matching - the same idea as Photoshop's Healing Brush, automated.
 *  preview() paints the detected spots as a coloured overlay.
 */

function tick() { return new Promise(function (r) { setTimeout(r, 0); }); }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

/* ------------------------------------------------------------------ blur / morphology */

// Separable box blur with zero padding; `iter` passes (2 passes ~ gaussian). `a` is modified in place.
function boxBlur(a, w, h, r, iter, tmp, col) {
  const inv = 1 / (2 * r + 1);
  for (let it = 0; it < iter; it++) {
    for (let y = 0; y < h; y++) {
      const o = y * w;
      let s = 0;
      const e = r < w - 1 ? r : w - 1;
      for (let x = 0; x <= e; x++) s += a[o + x];
      for (let x = 0; x < w; x++) {
        tmp[o + x] = s * inv;
        const ad = x + r + 1, sb = x - r;
        if (ad < w) s += a[o + ad];
        if (sb >= 0) s -= a[o + sb];
      }
    }
    col.fill(0);
    const e2 = r < h - 1 ? r : h - 1;
    for (let y = 0; y <= e2; y++) { const o = y * w; for (let x = 0; x < w; x++) col[x] += tmp[o + x]; }
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) a[o + x] = col[x] * inv;
      const ad = y + r + 1, sb = y - r;
      if (ad < h) { const q = ad * w; for (let x = 0; x < w; x++) col[x] += tmp[q + x]; }
      if (sb >= 0) { const q = sb * w; for (let x = 0; x < w; x++) col[x] -= tmp[q + x]; }
    }
  }
}

// Weighted ("normalised") blur: mean of vals over pixels with weight, plus the weight fraction in the window.
function wblur(vals, wt, w, h, r, iter, ws) {
  const n = w * h, num = new Float32Array(n), den = new Float32Array(n);
  for (let i = 0; i < n; i++) { const q = wt[i]; den[i] = q; num[i] = vals[i] * q; }
  boxBlur(num, w, h, r, iter, ws.tmp, ws.col);
  boxBlur(den, w, h, r, iter, ws.tmp, ws.col);
  for (let i = 0; i < n; i++) num[i] = den[i] > 1e-4 ? num[i] / den[i] : 0;
  return { mean: num, wsum: den };
}

// Square dilation of a sparse 0/1 mask (scatter form: cheap when few pixels are set).
function dilate(src, w, h, r) {
  const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
  if (r < 1) { out.set(src); return out; }
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      if (!src[o + x]) continue;
      const a = x - r < 0 ? 0 : x - r, b = x + r >= w ? w - 1 : x + r;
      for (let k = a; k <= b; k++) tmp[o + k] = 1;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!tmp[y * w + x]) continue;
      const a = y - r < 0 ? 0 : y - r, b = y + r >= h ? h - 1 : y + r;
      for (let k = a; k <= b; k++) out[k * w + x] = 1;
    }
  }
  return out;
}

// Two-pass chamfer distance transform: distance (px) to the nearest pixel of M.
function chamfer(M, bw, bh) {
  const INF = 1e9, S2 = 1.41421356, d = new Float32Array(bw * bh);
  for (let i = 0; i < d.length; i++) d[i] = M[i] ? 0 : INF;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const i = y * bw + x; let v = d[i];
      if (v === 0) continue;
      if (x > 0 && d[i - 1] + 1 < v) v = d[i - 1] + 1;
      if (y > 0) {
        if (d[i - bw] + 1 < v) v = d[i - bw] + 1;
        if (x > 0 && d[i - bw - 1] + S2 < v) v = d[i - bw - 1] + S2;
        if (x < bw - 1 && d[i - bw + 1] + S2 < v) v = d[i - bw + 1] + S2;
      }
      d[i] = v;
    }
  }
  for (let y = bh - 1; y >= 0; y--) {
    for (let x = bw - 1; x >= 0; x--) {
      const i = y * bw + x; let v = d[i];
      if (v === 0) continue;
      if (x < bw - 1 && d[i + 1] + 1 < v) v = d[i + 1] + 1;
      if (y < bh - 1) {
        if (d[i + bw] + 1 < v) v = d[i + bw] + 1;
        if (x < bw - 1 && d[i + bw + 1] + S2 < v) v = d[i + bw + 1] + S2;
        if (x > 0 && d[i + bw - 1] + S2 < v) v = d[i + bw - 1] + S2;
      }
      d[i] = v;
    }
  }
  return d;
}

// Fill unknown pixels (weight 0) of several channels by smooth interpolation of the known ones
// (push-pull pyramid, then Gauss-Seidel sweeps over `region` to make it harmonic, i.e. Laplace-smooth).
function fillHarmonic(ch, wg, bw, bh, regionIdx) {
  const nc = ch.length;
  const levels = [{ w: bw, h: bh, v: ch, g: wg }];
  for (;;) {
    const L = levels[levels.length - 1];
    if (L.w <= 2 || L.h <= 2) break;
    const cw = (L.w + 1) >> 1, chh = (L.h + 1) >> 1;
    const cv = [], cg = new Float32Array(cw * chh);
    for (let c = 0; c < nc; c++) cv.push(new Float32Array(cw * chh));
    for (let y = 0; y < chh; y++) {
      for (let x = 0; x < cw; x++) {
        let sw = 0; const sv = new Float64Array(nc);
        for (let dy = 0; dy < 2; dy++) {
          const py = 2 * y + dy; if (py >= L.h) continue;
          for (let dx = 0; dx < 2; dx++) {
            const px = 2 * x + dx; if (px >= L.w) continue;
            const g = L.g[py * L.w + px];
            if (g > 0) { sw += g; for (let c = 0; c < nc; c++) sv[c] += L.v[c][py * L.w + px] * g; }
          }
        }
        if (sw > 0) { const i = y * cw + x; for (let c = 0; c < nc; c++) cv[c][i] = sv[c] / sw; cg[i] = sw > 1 ? 1 : sw; }
      }
    }
    levels.push({ w: cw, h: chh, v: cv, g: cg });
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const A = levels[l], B = levels[l + 1];
    for (let y = 0; y < A.h; y++) {
      let fy = (y + 0.5) / 2 - 0.5; if (fy < 0) fy = 0; if (fy > B.h - 1) fy = B.h - 1;
      const y0 = Math.floor(fy), y1 = y0 + 1 < B.h ? y0 + 1 : y0, ty = fy - y0;
      for (let x = 0; x < A.w; x++) {
        const i = y * A.w + x, g = A.g[i];
        if (g >= 1) continue;
        let fx = (x + 0.5) / 2 - 0.5; if (fx < 0) fx = 0; if (fx > B.w - 1) fx = B.w - 1;
        const x0 = Math.floor(fx), x1 = x0 + 1 < B.w ? x0 + 1 : x0, tx = fx - x0;
        for (let c = 0; c < nc; c++) {
          const bv = B.v[c];
          const up = (bv[y0 * B.w + x0] * (1 - tx) + bv[y0 * B.w + x1] * tx) * (1 - ty) +
                     (bv[y1 * B.w + x0] * (1 - tx) + bv[y1 * B.w + x1] * tx) * ty;
          A.v[c][i] = g * A.v[c][i] + (1 - g) * up;
        }
      }
    }
  }
  // relax inside the region so the result is Laplace-smooth (known ring pixels stay fixed)
  for (let it = 0; it < 24; it++) {
    for (let k = 0; k < regionIdx.length; k++) {
      const i = regionIdx[k], x = i % bw, y = (i / bw) | 0;
      if (x === 0 || y === 0 || x === bw - 1 || y === bh - 1) continue;
      for (let c = 0; c < nc; c++) { const v = ch[c]; v[i] = 0.25 * (v[i - 1] + v[i + 1] + v[i - bw] + v[i + bw]); }
    }
  }
}

/* ------------------------------------------------------------------ detection */

function isSkin(r, g, b) {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  if (y < 30 || y > 250) return false;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return cb > 70 && cb < 135 && cr > 131 && cr < 183 && r - b >= 28 && r >= g;
}

// Sensitivity 0..100 -> detection threshold in "noise sigmas" (12 = only obvious spots ... 2.2 = very eager)
function thresholdFor(sens) { return 12 * Math.pow(2.2 / 12, clamp(sens, 0, 100) / 100); }

// Detection runs on a reduced copy (<= ~3 MP) so it stays fast on 24 MP files.
function chooseScale(W, H, maxSize) {
  if (!Number.isInteger(W) || W < 1 || !Number.isInteger(H) || H < 1 ||
      !Number.isFinite(maxSize) || maxSize <= 0) {
    throw new RangeError("Image dimensions and maximum spot size must be positive numbers.");
  }
  const byCount = Math.ceil(Math.sqrt((W * H) / 3.0e6));
  const bySize = Math.max(1, Math.floor(maxSize / 12));
  return Math.max(1, Math.min(byCount, bySize));
}

function defaultGrow(f, maxSize) { return Math.max(f + 1, Math.round(0.05 * maxSize)); }

// Convert MediaPipe SelfieMulticlass category labels to a full-resolution retouch mask.
// Model labels: 2 = body skin, 3 = face skin. Hair, clothing and accessories are excluded.
function semanticAreaMask(labels, maskW, maskH, W, H, mode) {
  if (!Number.isInteger(maskW) || maskW < 1 || !Number.isInteger(maskH) || maskH < 1 ||
      !Number.isInteger(W) || W < 1 || !Number.isInteger(H) || H < 1 ||
      !labels || labels.length !== maskW * maskH) {
    throw new RangeError("Segmentation labels must match positive mask and image dimensions.");
  }
  if (mode !== "face" && mode !== "face-skin") throw new RangeError("Unknown semantic detection area.");
  const mask = new Uint8Array(W * H);
  let facePixels = 0, skinPixels = 0;
  for (let y = 0; y < H; y++) {
    const my = Math.min(maskH - 1, Math.floor((y + 0.5) * maskH / H));
    for (let x = 0; x < W; x++) {
      const mx = Math.min(maskW - 1, Math.floor((x + 0.5) * maskW / W));
      const label = labels[my * maskW + mx];
      if (label === 3) facePixels++;
      if (label === 2 || label === 3) skinPixels++;
      if (label === 3 || (mode === "face-skin" && label === 2)) mask[y * W + x] = 255;
    }
  }
  return { mask: mask, facePixels: facePixels, skinPixels: skinPixels };
}

// Robust noise estimate (median absolute deviation) of the valid pixels.
function mad(vals, valid, n) {
  const bins = 800, scale = 20, hist = new Uint32Array(bins + 1);
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    if (!valid[i]) continue;
    let a = vals[i]; if (a < 0) a = -a;
    let b = (a * scale) | 0; if (b > bins) b = bins;
    hist[b]++; cnt++;
  }
  if (cnt < 50) return 1.5;
  let acc = 0; const half = cnt / 2;
  for (let b = 0; b <= bins; b++) { acc += hist[b]; if (acc >= half) return 1.4826 * (b + 0.5) / scale; }
  return 1.5;
}

// q-quantile of the valid pixels (values clipped to 0..maxV)
function quantile(vals, valid, n, q, maxV) {
  const bins = 800, scale = bins / maxV, hist = new Uint32Array(bins + 1);
  let cnt = 0;
  for (let i = 0; i < n; i++) {
    if (!valid[i]) continue;
    let b = (vals[i] * scale) | 0; if (b < 0) b = 0; if (b > bins) b = bins;
    hist[b]++; cnt++;
  }
  if (!cnt) return 0;
  let acc = 0; const target = cnt * q;
  for (let b = 0; b <= bins; b++) { acc += hist[b]; if (acc >= target) return (b + 0.5) / scale; }
  return maxV;
}

/*
 * rgb: chunky RGB Uint8 (W*H*3).  o: { sens, maxSize, grow, autoSkin, selMask?, protect? }
 *   maxSize  largest blemish diameter to touch, in pixels of the full-resolution image
 *   selMask  optional Uint8 W*H (255 = inside the user's selection)
 *   protect  optional Uint8 W*H (non-zero = moles / birthmarks that must be left alone)
 *   areaMask optional Uint8 W*H (non-zero = pixels permitted for detection and healing)
 */
function detect(rgb, W, H, o) {
  o = o || {};
  if (!Number.isInteger(W) || W < 1 || !Number.isInteger(H) || H < 1) {
    throw new RangeError("Image width and height must be positive integers.");
  }
  const pixelCount = W * H;
  if (!Number.isSafeInteger(pixelCount) || !rgb || typeof rgb.length !== "number" || rgb.length !== pixelCount * 3) {
    throw new RangeError("Expected an RGB pixel buffer containing exactly width × height × 3 values.");
  }
  const maxSize = o.maxSize == null ? 12 : Number(o.maxSize);
  const sensitivity = o.sens == null ? 50 : Number(o.sens);
  if (!Number.isFinite(maxSize) || maxSize <= 0) throw new RangeError("Maximum spot size must be greater than zero.");
  if (!Number.isFinite(sensitivity)) throw new RangeError("Sensitivity must be a finite number.");
  if (o.selMask && o.selMask.length !== pixelCount) throw new RangeError("Selection mask dimensions do not match the image.");
  if (o.protect && o.protect.length !== pixelCount) throw new RangeError("Protection mask dimensions do not match the image.");
  if (o.areaMask && o.areaMask.length !== pixelCount) throw new RangeError("Detection-area mask dimensions do not match the image.");
  if (o.grow != null && (!Number.isFinite(Number(o.grow)) || Number(o.grow) < 0)) throw new RangeError("Healing margin must be zero or greater.");
  o = Object.assign({}, o, { maxSize: maxSize, sens: clamp(sensitivity, 0, 100) });
  const f = chooseScale(W, H, maxSize);
  // Ceil is important: the last partial tile must still be analysed on odd-sized images.
  const w = Math.max(1, Math.ceil(W / f)), h = Math.max(1, Math.ceil(H / f)), n = w * h;
  const grow = o.grow != null ? Number(o.grow) : defaultGrow(f, maxSize);
  const dMaxW = maxSize / f;

  // ---- reduced working copy: green channel, redness (R-G), skin flag, protect flag, outside-selection flag
  const G = new Float32Array(n), RG = new Float32Array(n);
  const skin = new Uint8Array(n), prot = new Uint8Array(n), outSel = new Uint8Array(n), white = new Uint8Array(n);
  const area = f * f;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sr = 0, sg = 0, sb = 0, ss = 0, pp = 0, aa = 0, samples = 0;
      for (let dy = 0; dy < f && y * f + dy < H; dy++) {
        let p = (y * f + dy) * W + x * f;
        for (let dx = 0; dx < f && x * f + dx < W; dx++, p++) {
          const q = p * 3;
          sr += rgb[q]; sg += rgb[q + 1]; sb += rgb[q + 2];
          if (o.selMask) ss += o.selMask[p];
          if (o.protect && o.protect[p]) pp = 1;
          if (!o.areaMask || o.areaMask[p]) aa++;
          samples++;
        }
      }
      const denom = samples || 1;
      const i = y * w + x, r = sr / denom, g = sg / denom, b = sb / denom;
      G[i] = g; RG[i] = 100 * Math.log((r + 8) / (g + 8));   // colour ratio R/G in %: blemishes shift it, plain shading barely does
      skin[i] = ((!o.autoSkin || isSkin(r, g, b)) && aa / denom >= 0.5) ? 1 : 0;
      white[i] = (0.299 * r + 0.587 * g + 0.114 * b > 170 && r - b < 28) ? 1 : 0;   // teeth, eye whites, hot highlights
      if (o.selMask && ss / denom < 128) outSel[i] = 1;
      prot[i] = pp;
    }
  }
  const protD = dilate(prot, w, h, Math.ceil((grow + 5) / f) + 1);   // keep clear of protected spots
  const excl = new Uint8Array(n), wv = new Float32Array(n), wt = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    excl[i] = (outSel[i] | protD[i]) ? 1 : 0;
    wv[i] = excl[i] ? 0 : 1;
    wt[i] = (!excl[i] && skin[i]) ? 1 : 0;
  }

  // ---- background (what the skin should look like here) vs the pixel's own small-scale value
  const ws = { tmp: new Float32Array(n), col: new Float64Array(w) };
  const rS = Math.max(1, Math.round(dMaxW / 12)), rB = Math.max(3, Math.round(dMaxW * 0.8));
  function background(weights) {
    const a = wblur(G, weights, w, h, rB, 2, ws), b = wblur(RG, weights, w, h, rB, 2, ws);
    return { G: a.mean, RG: b.mean, W: a.wsum };
  }
  const bg1 = background(wt);

  // hair, eyebrows, dark moles: far darker than the skin around them. Cut out (with a margin) so they neither
  // become candidates, nor merge with a neighbouring blemish, nor pollute the background / small-scale estimates.
  const hair = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!excl[i] && bg1.W[i] > 0.55 && bg1.G[i] > 20 && (bg1.G[i] - G[i]) / bg1.G[i] > 0.4) hair[i] = 1;
  }
  const hairD = dilate(hair, w, h, Math.max(1, Math.round(2 / f)));
  const wv2 = new Float32Array(n);
  for (let i = 0; i < n; i++) wv2[i] = (excl[i] || hairD[i] || (o.areaMask && !skin[i])) ? 0 : 1;
  const smG = wblur(G, wv2, w, h, rS, 2, ws).mean, smRG = wblur(RG, wv2, w, h, rS, 2, ws).mean;

  // Noise is judged LOCALLY: busy areas (hair, fabric, stubble) need a much stronger contrast than smooth skin does.
  // `sw` = pixels allowed to contribute to the local noise estimate (candidate blemishes are left out of it).
  const rSig = Math.max(3, Math.round(rB * 1.2));
  function signals(bg, sw) {
    const S = new Float32Array(n), dG = new Float32Array(n), dR = new Float32Array(n), valid = new Uint8Array(n);
    const aG = new Float32Array(n), aC = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      valid[i] = (!excl[i] && !hairD[i] && (!o.areaMask || skin[i]) && bg1.W[i] > 0.55) ? 1 : 0;
      dG[i] = bg.G[i] - smG[i];         // darker (in green) than the surrounding skin
      dR[i] = smRG[i] - bg.RG[i];       // redder / browner than the surrounding skin
      aG[i] = Math.min(Math.abs(dG[i]), 3.75); aC[i] = Math.min(Math.abs(dR[i]), 3.0);   // clipped: outliers can't inflate it
    }
    const wgt = sw || valid;
    const mG = wblur(aG, wgt, w, h, rSig, 1, ws).mean, mC = wblur(aC, wgt, w, h, rSig, 1, ws).mean;
    const sGl = new Float32Array(n), sCl = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      sGl[i] = Math.max(1.5, 1.3 * mG[i]); sCl[i] = Math.max(1.2, 1.3 * mC[i]);
      if (!valid[i]) { S[i] = -1; continue; }
      const a = 0.5 * dG[i] / sGl[i], b = dR[i] / sCl[i];     // brightness alone counts half: shading is not a blemish
      S[i] = a > b ? a : b;
    }
    return { S: S, dG: dG, dR: dR, sGl: sGl, sCl: sCl, valid: valid };
  }

  const T = thresholdFor(o.sens), Tlow = Math.max(1.0, 0.5 * T);
  let sig = signals(bg1, null);
  // second pass: leave the candidate blemishes (and hair) out of the background and noise estimates
  const cand = new Uint8Array(n);
  for (let i = 0; i < n; i++) cand[i] = sig.S[i] >= Tlow ? 1 : 0;
  const candD = dilate(cand, w, h, 2);
  const sw = new Float32Array(n);
  for (let i = 0; i < n; i++) { sw[i] = (sig.valid[i] && !candD[i]) ? 1 : 0; if (candD[i] || hairD[i]) wt[i] = 0; }
  const bg = background(wt);
  sig = signals(bg, sw);
  const S = sig.S, dG = sig.dG;
  // "busy" areas (hair, fabric ...): noise level far above that of the calm skin -> not usable as donor / context
  const refG = quantile(sig.sGl, sig.valid, n, 0.25, 40), refC = quantile(sig.sCl, sig.valid, n, 0.25, 40);
  const rough = new Uint8Array(n);
  for (let i = 0; i < n; i++) rough[i] = (sig.sGl[i] > Math.max(2.2 * refG, 3.5) || sig.sCl[i] > Math.max(2.2 * refC, 3.0)) ? 1 : 0;

  // ---- blobs (hysteresis: seeds >= T, grown down to Tlow) + filters
  const visited = new Uint8Array(n), queue = new Int32Array(n), spotMap = new Int32Array(n);
  let qEnd = 0;
  const spots = [];
  const minDia = Math.max(2.5, dMaxW / 14), maxDia = dMaxW * 1.15;
  const minA = Math.PI / 4 * minDia * minDia, maxA = Math.PI / 4 * maxDia * maxDia;

  function ringSkinFraction(x0, y0, x1, y1) {
    const e = Math.max(3, Math.round(0.35 * Math.max(x1 - x0 + 1, y1 - y0 + 1)));
    let tot = 0, ok = 0;
    function test(x, y) { if (x < 0 || y < 0 || x >= w || y >= h) return; tot++; const i = y * w + x; if (skin[i] && !excl[i] && !hairD[i] && !rough[i]) ok++; }
    for (let x = x0 - e; x <= x1 + e; x += 2) { test(x, y0 - e); test(x, y1 + e); }
    for (let y = y0 - e; y <= y1 + e; y += 2) { test(x0 - e, y); test(x1 + e, y); }
    return tot ? ok / tot : 0;
  }

  // How well does the blob stand out from the skin right around it? Real blemishes sit on uniform skin;
  // nose creases, nostril edges, eye corners etc. have messy surroundings -> low score -> left alone.
  function localSNR(x0, y0, x1, y1, pkC, mnG) {
    const e1 = Math.max(2, Math.round(0.3 * Math.max(x1 - x0 + 1, y1 - y0 + 1))), e2 = e1 + Math.max(3, e1);
    const gv = [], cv = [];
    for (let y = Math.max(0, y0 - e2); y <= Math.min(h - 1, y1 + e2); y++) {
      for (let x = Math.max(0, x0 - e2); x <= Math.min(w - 1, x1 + e2); x++) {
        if (x >= x0 - e1 && x <= x1 + e1 && y >= y0 - e1 && y <= y1 + e1) continue;
        const i = y * w + x;
        if (excl[i] || hairD[i] || (o.areaMask && !skin[i])) continue;
        gv.push(smG[i]); cv.push(smRG[i]);
      }
    }
    if (gv.length < 20) return -1;
    function med(a) { const t = Float32Array.from(a).sort(); return t[t.length >> 1]; }
    function madOf(a, m) { return med(a.map(function (v) { return Math.abs(v - m); })) * 1.4826; }
    const mG = med(gv), mC = med(cv), sGr = Math.max(1.5, madOf(gv, mG)), sCr = Math.max(1.2, madOf(cv, mC));
    return Math.max((pkC - mC) / sCr, 0.5 * (mG - mnG) / sGr);
  }

  // Eyes, lips/teeth, nostrils and brows are not blemishes: skip anything with dark or white features close by.
  function sat(map) {
    const t = new Int32Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += map[y * w + x]; t[(y + 1) * (w + 1) + x + 1] = t[y * (w + 1) + x + 1] + row; } }
    return t;
  }
  const satDark = sat(hairD), satWhite = sat(white);
  function boxSum(t, x0, y0, x1, y1) {
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(w - 1, x1); y1 = Math.min(h - 1, y1);
    return t[(y1 + 1) * (w + 1) + x1 + 1] - t[y0 * (w + 1) + x1 + 1] - t[(y1 + 1) * (w + 1) + x0] + t[y0 * (w + 1) + x0];
  }
  function nearFeature(x0, y0, x1, y1) {
    const rr = Math.max(6, Math.round(1.5 * Math.max(x1 - x0 + 1, y1 - y0 + 1)));
    const ax0 = Math.max(0, x0 - rr), ay0 = Math.max(0, y0 - rr), ax1 = Math.min(w - 1, x1 + rr), ay1 = Math.min(h - 1, y1 + rr);
    const area = (ax1 - ax0 + 1) * (ay1 - ay0 + 1);
    return boxSum(satDark, ax0, ay0, ax1, ay1) / area > 0.10 || boxSum(satWhite, ax0, ay0, ax1, ay1) / area > 0.03;
  }

  const stats = { blobs: 0, nearFeature: 0, notIsolated: 0, tooSmall: 0, tooBig: 0, elongated: 0, hollow: 0, tooDark: 0, notSkin: 0, nearProtected: 0, softShadow: 0 };
  const seedList = [];
  for (let i = 0; i < n; i++) if (S[i] >= T) seedList.push(i);
  const seedArr = Int32Array.from(seedList).sort(function (a, b) { return S[b] - S[a]; });
  for (let si = 0; si < seedArr.length; si++) {
    const i = seedArr[si];
    if (visited[i]) continue;
    const thr = Math.max(Tlow, 0.4 * S[i]);
    const start = qEnd;
    queue[qEnd++] = i; visited[i] = 1;
    let head = start, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, maxS = 0, maxRel = 0, maxColorSignal = 0, touch = false, seeds = 0, pkC = -1e9, mnG = 1e9;
    while (head < qEnd) {
      const p = queue[head++], px = p % w, py = (p / w) | 0;
      sx += px; sy += py; sxx += px * px; syy += py * py; sxy += px * py;
      if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py;
      if (S[p] > maxS) maxS = S[p];
      if (S[p] >= T) seeds++;
      if (smRG[p] > pkC) pkC = smRG[p];
      if (smG[p] < mnG) mnG = smG[p];
      const colorSignal = sig.sCl[p] > 0 ? sig.dR[p] / sig.sCl[p] : 0;
      if (colorSignal > maxColorSignal) maxColorSignal = colorSignal;
      const rel = bg.G[p] > 1 ? dG[p] / bg.G[p] : 0; if (rel > maxRel) maxRel = rel;
      for (let dy = -1; dy <= 1; dy++) {
        const qy = py + dy; if (qy < 0 || qy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const qx = px + dx; if (qx < 0 || qx >= w || (dx === 0 && dy === 0)) continue;
          const q = qy * w + qx;
          if (protD[q]) touch = true;
          if (!visited[q] && S[q] >= thr) { visited[q] = 1; queue[qEnd++] = q; }
        }
      }
    }
    for (let k = start; k < qEnd; k++) {
      const p = queue[k], px = p % w, py = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const qx = px + dx, qy = py + dy;
        if (qx >= 0 && qy >= 0 && qx < w && qy < h) visited[qy * w + qx] = 1;
      }
    }
    const a = qEnd - start;
    stats.blobs++;
    const bwd = x1 - x0 + 1, bht = y1 - y0 + 1;
    let why = "";
    if (a < minA || seeds < 3) why = "tooSmall";
    else if (a > maxA) why = "tooBig";
    else if (touch) why = "nearProtected";
    else {
      // Diffuse shadows usually darken skin without changing its red/green ratio. Keep
      // compact dark marks eligible, but reject larger, low-chroma regions with a
      // broad or elongated footprint. This is intentionally conservative.
      const maxDim = Math.max(bwd, bht), minDim = Math.max(1, Math.min(bwd, bht));
      const aspect = maxDim / minDim;
      const shadowSize = Math.max(4, Math.round(dMaxW * 0.18));
      const broadLowChroma = o.avoidShadows !== false &&
        maxColorSignal < 0.9 &&
        maxDim >= shadowSize &&
        (aspect >= 1.55 || a >= Math.max(minA * 1.8, 24));
      if (broadLowChroma) why = "softShadow";
      if (!why && a >= 10) {
        const mx = sx / a, my = sy / a;
        const cxx = sxx / a - mx * mx + 1 / 12, cyy = syy / a - my * my + 1 / 12, cxy = sxy / a - mx * my;
        const tr = (cxx + cyy) / 2, dd = Math.sqrt(((cxx - cyy) / 2) * ((cxx - cyy) / 2) + cxy * cxy);
        if (Math.sqrt((tr + dd) / Math.max(tr - dd, 1e-6)) > 3.2) why = "elongated";
      }
      if (!why && a / (bwd * bht) < 0.4) why = "hollow";
      else if (!why && maxRel > 0.55) why = "tooDark";             // hair, brows, pupils ...
      else if (!why && ringSkinFraction(x0, y0, x1, y1) < 0.6) why = "notSkin";
      if (!why && nearFeature(x0, y0, x1, y1)) why = "nearFeature";
      if (!why && localSNR(x0, y0, x1, y1, pkC, mnG) < 0.8 * T) why = "notIsolated";
    }
    if (why) {
      stats[why]++;
      if (o.debug) o.debug.push({ why: why, cx: (x0 + x1 + 1) / 2 * f, cy: (y0 + y1 + 1) / 2 * f, w: bwd * f, h: bht * f, area: a, seeds: seeds, score: +maxS.toFixed(1) });
      continue;
    }
    spots.push({ x0: x0, y0: y0, x1: x1, y1: y1, start: start, end: qEnd, area: a, score: maxS });
    const id = spots.length;
    for (let k = start; k < qEnd; k++) spotMap[queue[k]] = id;
  }
  return { S: o.debug ? S : null, hairD: hairD, f: f, w: w, h: h, W: W, H: H, n: n, grow: grow, spots: spots, spotMap: spotMap, queue: queue,
           skin: skin, protD: protD, hairD: hairD, rough: rough, excl: excl, areaMask: o.areaMask || null, T: T, sigma: [refG, refC], dMaxW: dMaxW, stats: stats };
}

/* ------------------------------------------------------------------ geometry shared by heal() and preview() */

function spotGeom(det, s, reach) {
  const f = det.f, W = det.W, H = det.H, w = det.w;
  const x0 = s.x0 * f, y0 = s.y0 * f, x1 = (s.x1 + 1) * f, y1 = (s.y1 + 1) * f;
  const bx0 = Math.max(0, x0 - reach), by0 = Math.max(0, y0 - reach);
  const bx1 = Math.min(W, x1 + reach), by1 = Math.min(H, y1 + reach);
  const bw = bx1 - bx0, bh = by1 - by0, M = new Uint8Array(bw * bh);
  for (let k = s.start; k < s.end; k++) {
    const p = det.queue[k], fx = (p % w) * f - bx0, fy = ((p / w) | 0) * f - by0;
    for (let dy = 0; dy < f; dy++) {
      const yy = fy + dy; if (yy < 0 || yy >= bh) continue;
      for (let dx = 0; dx < f; dx++) { const xx = fx + dx; if (xx >= 0 && xx < bw) M[yy * bw + xx] = 1; }
    }
  }
  return { bx0: bx0, by0: by0, bw: bw, bh: bh, M: M, x0: x0, y0: y0, x1: x1, y1: y1 };
}

function footprint(det, pad) {
  let ux0 = det.W, uy0 = det.H, ux1 = 0, uy1 = 0;
  for (const s of det.spots) {
    const a = Math.max(0, s.x0 * det.f - pad), b = Math.max(0, s.y0 * det.f - pad);
    const c = Math.min(det.W, (s.x1 + 1) * det.f + pad), d = Math.min(det.H, (s.y1 + 1) * det.f + pad);
    if (a < ux0) ux0 = a; if (b < uy0) uy0 = b; if (c > ux1) ux1 = c; if (d > uy1) uy1 = d;
  }
  return { x: ux0, y: uy0, w: Math.max(0, ux1 - ux0), h: Math.max(0, uy1 - uy0) };
}

/* ------------------------------------------------------------------ preview overlay */

function preview(det, o) {
  const grow = det.grow, fe = Math.max(2, Math.round(grow * 0.6));
  const fp = footprint(det, grow + fe + 1);
  const out = new Uint8Array(fp.w * fp.h * 4);
  for (const s of det.spots) {
    const g = spotGeom(det, s, grow + fe + 2), d = chamfer(g.M, g.bw, g.bh);
    for (let ly = 0; ly < g.bh; ly++) {
      for (let lx = 0; lx < g.bw; lx++) {
        const dd = d[ly * g.bw + lx];
        if (dd > grow + 1.5) continue;
        const gx = g.bx0 + lx, gy = g.by0 + ly;
        if (det.areaMask && !det.areaMask[gy * det.W + gx]) continue;
        const ox = gx - fp.x, oy = gy - fp.y;
        if (ox < 0 || oy < 0 || ox >= fp.w || oy >= fp.h) continue;
        const q = (oy * fp.w + ox) * 4, a = dd > grow ? 255 : 140;
        if (out[q + 3] < a) { out[q] = 255; out[q + 1] = 30; out[q + 2] = 110; out[q + 3] = a; }
      }
    }
  }
  return { rgba: out, x: fp.x, y: fp.y, w: fp.w, h: fp.h, count: det.spots.length };
}

/* ------------------------------------------------------------------ healing */

/*
 * Heals every detected spot. `rgb` is updated in place (so later spots see already-healed neighbours) and the
 * same result is returned as an RGBA patch (alpha = how much to blend), ready to become a separate layer.
 * o: { strength 0..100, selMask? }
 */
async function heal(rgb, W, H, det, o, hooks) {
  o = o || {};
  hooks = hooks || {};
  const f = det.f, w = det.w, spots = det.spots;
  const grow = det.grow, F = Math.max(2, Math.round(grow * 0.6)), R = grow + F, ringW = 2;
  const requestedStrength = o.strength == null ? 100 : Number(o.strength);
  if (!Number.isFinite(requestedStrength)) throw new RangeError("Healing strength must be a finite number.");
  const strength = clamp(requestedStrength, 0, 100) / 100;
  const sel = o.selMask || null;
  const fp = footprint(det, R + 1);
  const result = { rgba: null, x: fp.x, y: fp.y, w: fp.w, h: fp.h, count: 0, skipped: 0 };
  if (!spots.length) return result;
  const out = new Uint8Array(fp.w * fp.h * 4);
  result.rgba = out;

  // pixels a donor patch may be copied from: skin, not near a protected mark, not near any detected spot
  const sp = new Uint8Array(det.n);
  for (let i = 0; i < det.n; i++) sp[i] = det.spotMap[i] > 0 ? 1 : 0;
  const block = dilate(sp, w, det.h, Math.ceil((R + 3) / f) + 1);
  const donorOK = new Uint8Array(det.n);
  for (let i = 0; i < det.n; i++) donorOK[i] = (det.skin[i] && !det.protD[i] && !det.hairD[i] && !det.rough[i] && !block[i]) ? 1 : 0;
  const done = new Uint8Array(spots.length);
  function widx(gx, gy) { let wx = (gx / f) | 0, wy = (gy / f) | 0; if (wx >= w) wx = w - 1; if (wy >= det.h) wy = det.h - 1; return wy * w + wx; }
  function ctxOK(gx, gy) {       // usable as "surrounding skin" for a spot
    if (det.areaMask && !det.areaMask[gy * W + gx]) return false;
    const wi = widx(gx, gy), m = det.spotMap[wi];
    return (m === 0 || done[m - 1] === 1) && !det.protD[wi] && !det.hairD[wi] && !det.rough[wi] && det.skin[wi] === 1;
  }
  function subsample(a, maxN) { if (a.length <= maxN) return a; const st = a.length / maxN, r = []; for (let k = 0; k < maxN; k++) r.push(a[(k * st) | 0]); return r; }

  for (let si = 0; si < spots.length; si++) {
    if (hooks.cancelled && hooks.cancelled()) break;
    if (si % 6 === 0) { if (hooks.progress) hooks.progress(si / spots.length); await tick(); }
    const s = spots[si];
    const Dc = Math.max((s.x1 - s.x0 + 1) * f, (s.y1 - s.y0 + 1) * f);
    const bandW = clamp(Math.round(0.3 * Dc), 4, 16);
    const g = spotGeom(det, s, R + bandW + 2), bw = g.bw, bh = g.bh, bx0 = g.bx0, by0 = g.by0;
    const dist = chamfer(g.M, bw, bh);

    // local zones: inside the healed area, and the band of untouched skin around it
    const inIdx = [], bandIdx = [], ringIdx = [], regionIdx = [];
    let ringAll = 0, bandAll = 0;
    for (let ly = 0; ly < bh; ly++) {
      for (let lx = 0; lx < bw; lx++) {
        const li = ly * bw + lx, dd = dist[li];
        if (dd <= R) {
          const gx = bx0 + lx, gy = by0 + ly;
          if (!det.areaMask || det.areaMask[gy * W + gx]) { inIdx.push(li); regionIdx.push(li); }
        } else if (dd <= R + bandW) {
          bandAll++; if (dd <= R + ringW) ringAll++;
          if (ctxOK(bx0 + lx, by0 + ly)) { bandIdx.push(li); if (dd <= R + ringW) ringIdx.push(li); }
        }
      }
    }
    // not enough clean skin around it (edge of the face, hairline, ...): better to leave it than to guess
    if (ringIdx.length < 12 || bandIdx.length < 24 || ringIdx.length < 0.7 * ringAll || bandIdx.length < 0.55 * bandAll) { result.skipped++; continue; }

    // ---- donor search: which nearby clean patch matches this spot's surroundings best?
    const sr = subsample(bandIdx, 220), sI = subsample(inIdx, 100);
    const nr = sr.length, ni = sI.length;
    const rx = new Int32Array(nr), ry = new Int32Array(nr), tr = new Float32Array(nr * 3);
    for (let k = 0; k < nr; k++) {
      rx[k] = bx0 + (sr[k] % bw); ry[k] = by0 + ((sr[k] / bw) | 0);
      const q = (ry[k] * W + rx[k]) * 3; tr[k * 3] = rgb[q]; tr[k * 3 + 1] = rgb[q + 1]; tr[k * 3 + 2] = rgb[q + 2];
    }
    const ix = new Int32Array(ni), iy = new Int32Array(ni);
    for (let k = 0; k < ni; k++) { ix[k] = bx0 + (sI[k] % bw); iy[k] = by0 + ((sI[k] / bw) | 0); }
    // Estimate the target skin texture in luminance, not a single colour channel.
    // Matching texture in both directions avoids choosing a donor that is either waxier
    // or noticeably grainier than the skin surrounding the blemish.
    let tM = 0, tV = 0;
    for (let k = 0; k < nr; k++) tM += 0.299 * tr[k * 3] + 0.587 * tr[k * 3 + 1] + 0.114 * tr[k * 3 + 2];
    tM /= nr;
    for (let k = 0; k < nr; k++) {
      const lum = 0.299 * tr[k * 3] + 0.587 * tr[k * 3 + 1] + 0.114 * tr[k * 3 + 2];
      const d = lum - tM; tV += d * d;
    }
    tV /= nr;

    // Fit the target ring's low-frequency luminance slope in spot-relative coordinates.
    // The donor search compares texture and colour already; this extra term makes it prefer
    // patches with the same local light falloff direction and strength (useful on cheek/jaw curves).
    const tcx = ((s.x0 + s.x1 + 1) * 0.5) * f;
    const tcy = ((s.y0 + s.y1 + 1) * 0.5) * f;
    const tx = new Float32Array(nr), ty = new Float32Array(nr);
    let mx = 0, my = 0;
    for (let k = 0; k < nr; k++) {
      tx[k] = (rx[k] + 0.5 - tcx) / Dc;
      ty[k] = (ry[k] + 0.5 - tcy) / Dc;
      mx += tx[k]; my += ty[k];
    }
    mx /= nr; my /= nr;
    let xx = 0, xy = 0, yy = 0, xl = 0, yl = 0;
    for (let k = 0; k < nr; k++) {
      const x = tx[k] - mx, y = ty[k] - my;
      const lum = 0.299 * tr[k * 3] + 0.587 * tr[k * 3 + 1] + 0.114 * tr[k * 3 + 2];
      const l = lum - tM;
      xx += x * x; xy += x * y; yy += y * y;
      xl += x * l; yl += y * l;
    }
    const gradDet = xx * yy - xy * xy;
    const tGX = gradDet > 1e-8 ? (xl * yy - yl * xy) / gradDet : 0;
    const tGY = gradDet > 1e-8 ? (yl * xx - xl * xy) / gradDet : 0;

    function evalOffset(dx, dy) {
      for (let k = 0; k < nr; k++) {
        const x = rx[k] + dx, y = ry[k] + dy;
        if (x < 0 || y < 0 || x >= W || y >= H ||
            (det.areaMask && !det.areaMask[y * W + x]) || !donorOK[widx(x, y)]) return -1;
      }
      let im = 0, iv = 0;
      for (let k = 0; k < ni; k++) {
        const x = ix[k] + dx, y = iy[k] + dy;
        if (x < 0 || y < 0 || x >= W || y >= H ||
            (det.areaMask && !det.areaMask[y * W + x]) || !donorOK[widx(x, y)]) return -1;
        const q = (y * W + x) * 3;
        im += 0.299 * rgb[q] + 0.587 * rgb[q + 1] + 0.114 * rgb[q + 2];
      }
      im /= ni;
      for (let k = 0; k < ni; k++) {
        const x = ix[k] + dx, y = iy[k] + dy, q = (y * W + x) * 3;
        const lum = 0.299 * rgb[q] + 0.587 * rgb[q + 1] + 0.114 * rgb[q + 2];
        const d = lum - im; iv += d * d;
      }
      iv /= ni;
      let cost = 0;
      for (let c = 0; c < 3; c++) {
        let s1 = 0, s2 = 0;
        for (let k = 0; k < nr; k++) { const d = tr[k * 3 + c] - rgb[((ry[k] + dy) * W + rx[k] + dx) * 3 + c]; s1 += d; s2 += d * d; }
        cost += s2 / nr - (s1 / nr) * (s1 / nr);
      }
      const textureMismatch = Math.abs(iv - tV);

      // Compare the donor's fitted luminance slope at the same relative sample positions.
      // Unlike a simple variance penalty, this explicitly distinguishes light gradients by direction.
      let dMean = 0;
      for (let k = 0; k < nr; k++) {
        const q = ((ry[k] + dy) * W + rx[k] + dx) * 3;
        dMean += 0.299 * rgb[q] + 0.587 * rgb[q + 1] + 0.114 * rgb[q + 2];
      }
      dMean /= nr;
      let dxLum = 0, dyLum = 0;
      for (let k = 0; k < nr; k++) {
        const q = ((ry[k] + dy) * W + rx[k] + dx) * 3;
        const lum = 0.299 * rgb[q] + 0.587 * rgb[q + 1] + 0.114 * rgb[q + 2];
        const d = lum - dMean;
        dxLum += (tx[k] - mx) * d;
        dyLum += (ty[k] - my) * d;
      }
      const dGX = gradDet > 1e-8 ? (dxLum * yy - dyLum * xy) / gradDet : 0;
      const dGY = gradDet > 1e-8 ? (dyLum * xx - dxLum * xy) / gradDet : 0;
      const gradientMismatch = (dGX - tGX) * (dGX - tGX) + (dGY - tGY) * (dGY - tGY);
      return cost + 0.75 * textureMismatch + 2.5 * gradientMismatch;
    }

    const Rb = Math.sqrt(Dc * Dc * 2) / 2 + R + bandW + 1, L0 = 2 * Rb;
    let best = null, bestCost = 1e30, valid = 0;
    for (let k = 0; k < 14; k++) {
      if (k >= 6 && valid > 0) break;
      const L = L0 * (1 + 0.45 * k);
      for (let a = 0; a < 16; a++) {
        const th = (a + (k & 1) * 0.5) * (Math.PI / 8);
        const dx = Math.round(L * Math.cos(th)), dy = Math.round(L * Math.sin(th));
        const c = evalOffset(dx, dy);
        if (c < 0) continue;
        valid++;
        const cc = c * (1 + 0.03 * k);
        if (cc < bestCost) { bestCost = cc; best = [dx, dy]; }
      }
    }
    const ddx = best ? best[0] : 0, ddy = best ? best[1] : 0;
    if (best && hooks.donor) hooks.donor({ spotIndex: si, dx: ddx, dy: ddy, cost: bestCost });

    // ---- Poisson-style fill: result = donor + smooth interpolation of (target - donor) measured on the ring
    const nL = bw * bh, dv = [new Float32Array(nL), new Float32Array(nL), new Float32Array(nL)], wg = new Float32Array(nL);
    let known = 0;
    for (let k = 0; k < ringIdx.length; k++) {
      const li = ringIdx[k], gx = bx0 + (li % bw), gy = by0 + ((li / bw) | 0);
      const q = (gy * W + gx) * 3;
      if (best) {
        const x = gx + ddx, y = gy + ddy;
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const p = (y * W + x) * 3;
        dv[0][li] = rgb[q] - rgb[p]; dv[1][li] = rgb[q + 1] - rgb[p + 1]; dv[2][li] = rgb[q + 2] - rgb[p + 2];
      } else { dv[0][li] = rgb[q]; dv[1][li] = rgb[q + 1]; dv[2][li] = rgb[q + 2]; }
      wg[li] = 1; known++;
    }
    if (known < 8) { result.skipped++; continue; }
    fillHarmonic(dv, wg, bw, bh, regionIdx);

    // ---- write: healed colour + feathered alpha into the RGBA patch, and into rgb for the following spots
    for (let k = 0; k < regionIdx.length; k++) {
      const li = regionIdx[k], gx = bx0 + (li % bw), gy = by0 + ((li / bw) | 0), dd = dist[li];
      let a = dd <= grow ? 1 : 1 - (dd - grow) / F;
      a = a * a * (3 - 2 * a) * strength;                              // smoothstep feather
      if (sel) a *= sel[gy * W + gx] / 255;
      if (det.areaMask) a *= det.areaMask[gy * W + gx] / 255;
      if (a <= 0.004) continue;
      const q = (gy * W + gx) * 3, p = best ? ((gy + ddy) * W + gx + ddx) * 3 : -1;
      const nv0 = clamp(Math.round((p >= 0 ? rgb[p] : 0) + dv[0][li]), 0, 255);
      const nv1 = clamp(Math.round((p >= 0 ? rgb[p + 1] : 0) + dv[1][li]), 0, 255);
      const nv2 = clamp(Math.round((p >= 0 ? rgb[p + 2] : 0) + dv[2][li]), 0, 255);
      const rel = nv1 > 20 ? (nv1 - rgb[q + 1]) / nv1 : 0;             // far darker than healed skin = hair: keep it
      if (rel > 0.42) { a *= 1 - clamp((rel - 0.42) / 0.16, 0, 1); if (a <= 0.004) continue; }
      const ox = gx - fp.x, oy = gy - fp.y;
      if (ox >= 0 && oy >= 0 && ox < fp.w && oy < fp.h) {
        const oq = (oy * fp.w + ox) * 4, a8 = Math.round(a * 255);
        if (out[oq + 3] <= a8) { out[oq] = nv0; out[oq + 1] = nv1; out[oq + 2] = nv2; out[oq + 3] = a8; }
      }
      rgb[q] = Math.round(rgb[q] * (1 - a) + nv0 * a);
      rgb[q + 1] = Math.round(rgb[q + 1] * (1 - a) + nv1 * a);
      rgb[q + 2] = Math.round(rgb[q + 2] * (1 - a) + nv2 * a);
    }
    done[si] = 1; result.count++;
  }
  if (hooks.progress) hooks.progress(1);
  return result;
}

module.exports = { detect: detect, heal: heal, preview: preview, thresholdFor: thresholdFor, chooseScale: chooseScale, defaultGrow: defaultGrow, semanticAreaMask: semanticAreaMask };
