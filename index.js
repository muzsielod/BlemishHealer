"use strict";
/*
 * Blemish Healer - Photoshop (UXP) panel.
 * This file talks to Photoshop and runs bundled, on-device semantic segmentation when a face/skin area is selected.
 */
const { app, core, action, imaging } = require("photoshop");
const Core = require("./core.js");

const PROTECT = "Protected (moles & birthmarks)";
const PREVIEW = "Blemish preview (temporary)";
const RESULT = "Blemish removal";
const state = { targetId: null };

function $(id) { return document.getElementById(id); }
function tick() { return new Promise(function (r) { setTimeout(r, 0); }); }

/* ------------------------------------------------------------------ panel UI helpers */

function status(msg, isErr) { const el = $("status"); el.textContent = msg; el.className = isErr ? "err" : ""; }

let activeTabId = "tab-detection";

function storeTabState() {
  const scroller = $("panel-scroll");
  try {
    localStorage.setItem("bh.panelTab", activeTabId);
    if (scroller) localStorage.setItem("bh.panelScroll." + activeTabId, String(scroller.scrollTop));
  } catch (e) { /* storage may be unavailable in some UXP contexts */ }
}

function activateTab(selectedTab) {
  if (!selectedTab) return;
  storeTabState();
  activeTabId = selectedTab.id;
  const tabs = document.querySelectorAll('[role="tab"]');
  Array.prototype.forEach.call(tabs, function (tab) {
    const active = tab === selectedTab;
    tab.setAttribute("aria-selected", active ? "true" : "false");
    tab.setAttribute("tabindex", active ? "0" : "-1");
  });

  const selectedPanel = selectedTab.getAttribute("aria-controls");
  const panels = document.querySelectorAll(".tab-panel");
  Array.prototype.forEach.call(panels, function (panel) {
    panel.hidden = panel.id !== selectedPanel;
  });

  const scroller = $("panel-scroll");
  if (scroller) {
    let saved = 0;
    try { saved = Number(localStorage.getItem("bh.panelScroll." + activeTabId)) || 0; } catch (e) { /* ignore */ }
    scroller.scrollTop = saved;
  }
  storeTabState();
}

function initTabs() {
  const tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));
  const scroller = $("panel-scroll");
  let savedTab = null;
  try { savedTab = localStorage.getItem("bh.panelTab"); } catch (e) { /* ignore */ }
  const initial = tabs.find(function (tab) { return tab.id === savedTab; }) || tabs[0];
  if (scroller) scroller.addEventListener("scroll", storeTabState);
  tabs.forEach(function (tab, index) {
    tab.addEventListener("click", function () { activateTab(tab); });
    tab.addEventListener("keydown", function (event) {
      let next = index;
      if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      else return;
      event.preventDefault();
      tabs[next].focus();
      activateTab(tabs[next]);
    });
  });
  activateTab(initial);
}

function busy(on) {
  ["btn-preview", "btn-apply", "btn-mark", "btn-paint", "btn-clear"].forEach(function (id) {
    const b = $(id); if (!b) return;
    if (on) b.setAttribute("disabled", "true"); else b.removeAttribute("disabled");
  });
}

function activeDoc() { try { return app.activeDocument || null; } catch (e) { return null; } }

function params(doc) {
  const long = doc ? Math.max(doc.width, doc.height) : 4000;
  const size = +$("size").value;                       // tenths of a percent of the image's long side
  return {
    sens: +$("sens").value, strength: +$("str").value,
    maxSize: Math.max(8, Math.round(long * size / 1000)), sizePct: size / 10,
    merged: !!$("merged").checked, autoSkin: !!$("skin").checked, area: $("area").value,
    avoidShadows: !!$("shadows").checked
  };
}

function refreshLabels() {
  const p = params(activeDoc());
  $("v-sens").textContent = String(Math.round(p.sens));
  $("v-size").textContent = p.sizePct.toFixed(1) + "%  (" + p.maxSize + " px)";
  $("v-str").textContent = Math.round(p.strength) + "%";
}

const PREF = { sens: "bh.sens", size: "bh.size", str: "bh.str" };
function loadPrefs() {
  try {
    for (const id in PREF) { const v = localStorage.getItem(PREF[id]); if (v !== null && v !== "") $(id).value = +v; }
    const m = localStorage.getItem("bh.merged"); if (m !== null) $("merged").checked = (m === "1");
    const s = localStorage.getItem("bh.skin"); if (s !== null) $("skin").checked = (s === "1");
    const sh = localStorage.getItem("bh.avoidShadows"); if (sh !== null) $("shadows").checked = (sh === "1");
    const area = localStorage.getItem("bh.area"); if (area === "face" || area === "face-skin" || area === "whole") $("area").value = area;
  } catch (e) { /* storage not available: defaults are fine */ }
}
function savePrefs() {
  try {
    for (const id in PREF) localStorage.setItem(PREF[id], String($(id).value));
    localStorage.setItem("bh.merged", $("merged").checked ? "1" : "0");
    localStorage.setItem("bh.skin", $("skin").checked ? "1" : "0");
    localStorage.setItem("bh.avoidShadows", $("shadows").checked ? "1" : "0");
    localStorage.setItem("bh.area", $("area").value);
  } catch (e) { /* ignore */ }
}

/* ------------------------------------------------------------------ Photoshop helpers */

// Everything that changes the document must run inside executeAsModal.
async function modal(name, fn) {
  busy(true);
  try { await core.executeAsModal(fn, { commandName: name }); return true; }
  catch (e) { console.log(e); status(String(e && e.message ? e.message : e), true); return false; }
  finally { busy(false); }
}

async function bp(desc) {
  const r = await action.batchPlay([desc], {});
  if (r && r[0] && r[0]._obj === "error") throw new Error(r[0].message || "Photoshop command failed");
  return r;
}

function walk(layers, fn) {
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i]; fn(l);
    if (l.layers && l.layers.length) walk(l.layers, fn);
  }
}
function findLayer(doc, pred) { let hit = null; walk(doc.layers, function (l) { if (!hit && pred(l)) hit = l; }); return hit; }
function allLayers(doc, pred) { const out = []; walk(doc.layers, function (l) { if (pred(l)) out.push(l); }); return out; }
function isGenerated(l) {
  const name = String(l && l.name || "");
  return name === PROTECT || name.indexOf(PREVIEW) === 0 || name.indexOf(RESULT) === 0;
}
function isHelper(l) { return !!l && isGenerated(l); }

// The layer to retouch: the active one (or, if a helper layer is active, the photo layer used last). null = use the merged image.
function pickTarget(doc) {
  let l = doc.activeLayers && doc.activeLayers.length ? doc.activeLayers[0] : null;
  if (l && isHelper(l)) l = state.targetId != null ? findLayer(doc, function (x) { return x.id === state.targetId; }) : null;
  if (l && String(l.kind).toLowerCase().indexOf("group") >= 0) l = null;
  return l;
}

function inter(a, b) {
  return { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
}
function selectionBounds(doc) {
  try {
    const b = doc.selection && doc.selection.bounds;
    if (b && b.right > b.left && b.bottom > b.top) return { left: Math.floor(b.left), top: Math.floor(b.top), right: Math.ceil(b.right), bottom: Math.ceil(b.bottom) };
  } catch (e) { /* no selection */ }
  return null;
}
function rectOf(R) { return { left: R.left, top: R.top, right: R.left + R.w, bottom: R.top + R.h }; }

async function selectLayer(layer) {
  await bp({ _obj: "select", _target: [{ _ref: "layer", _id: layer.id }], makeVisible: false });
}

/* ------------------------------------------------------------------ pixel I/O */

// 8-bit RGB of a layer (or of the whole visible image when layer is null) inside `bounds`.
async function readRGB(doc, layer, bounds) {
  const opt = { documentID: doc.id, sourceBounds: bounds, colorSpace: "RGB", componentSize: 8, applyAlpha: true };
  if (layer) opt.layerID = layer.id;
  const res = await imaging.getPixels(opt);
  const img = res.imageData;
  try {
    const w = img.width, h = img.height, comps = img.components;
    let data = await img.getData({ chunky: true });
    const profile = img.colorProfile;
    if (comps === 4) {
      const rgb = new Uint8Array(w * h * 3);
      for (let i = 0, j = 0, k = 0; i < w * h; i++, j += 4, k += 3) { rgb[k] = data[j]; rgb[k + 1] = data[j + 1]; rgb[k + 2] = data[j + 2]; }
      data = rgb;
    }
    const sb = res.sourceBounds || bounds;      // Photoshop may trim the request to where the layer really has pixels
    return { data: data, w: w, h: h, left: sb.left, top: sb.top, profile: profile };
  } finally {
    if (img && typeof img.dispose === "function") img.dispose();
  }
}

// Keep one segmenter instance for the panel lifetime; repeated previews then reuse the loaded WASM/model.
let semanticSegmenterPromise = null;
async function getSemanticSegmenter() {
  if (!semanticSegmenterPromise) {
    semanticSegmenterPromise = (async function () {
      const uxp = require("uxp");
      const localFS = uxp.storage.localFileSystem;
      const pluginFolder = await localFS.getPluginFolder();
      const wasmFolder = await pluginFolder.getEntry("vendor/mediapipe/wasm");
      const modelFile = await pluginFolder.getEntry("vendor/mediapipe/selfie_multiclass_256x256.tflite");
      const modelBuffer = await modelFile.read({ format: uxp.storage.formats.binary });
      const wasmUrl = localFS.getFsUrl(wasmFolder);
      const { FilesetResolver, ImageSegmenter } = require("./vendor/mediapipe/vision_bundle.js");
      const vision = await FilesetResolver.forVisionTasks(wasmUrl);
      return ImageSegmenter.createFromOptions(vision, {
        baseOptions: { modelAssetBuffer: new Uint8Array(modelBuffer), delegate: "CPU" },
        runningMode: "IMAGE",
        outputCategoryMask: true,
        outputConfidenceMasks: false
      });
    })();
  }
  try { return await semanticSegmenterPromise; }
  catch (error) {
    semanticSegmenterPromise = null;
    const message = String(error && error.message ? error.message : error);
    if (message.indexOf("Cannot find module") >= 0 || message.indexOf("No such file") >= 0) {
      throw new Error("Face/skin assets are missing. Run node scripts/fetch_face_assets.js before loading the plugin.");
    }
    throw error;
  }
}

async function createSemanticAreaMask(src, mode) {
  // UXP's 2D canvas implementation is incomplete on some Photoshop builds.
  // Build a small PhotoshopImageData buffer and use Adobe's supported JPEG
  // bridge to provide MediaPipe with an HTMLImageElement instead.
  const scale = Math.min(1, 512 / Math.max(src.w, src.h));
  const inputW = Math.max(1, Math.round(src.w * scale));
  const inputH = Math.max(1, Math.round(src.h * scale));
  const rgb = new Uint8Array(inputW * inputH * 3);
  for (let y = 0; y < inputH; y++) {
    const sy = Math.min(src.h - 1, Math.floor((y + 0.5) * src.h / inputH));
    for (let x = 0; x < inputW; x++) {
      const sx = Math.min(src.w - 1, Math.floor((x + 0.5) * src.w / inputW));
      const si = (sy * src.w + sx) * 3, di = (y * inputW + x) * 3;
      rgb[di] = src.data[si];
      rgb[di + 1] = src.data[si + 1];
      rgb[di + 2] = src.data[si + 2];
    }
  }

  const imageOptions = {
    width: inputW, height: inputH, components: 3, chunky: true, colorSpace: "RGB"
  };
  if (src.profile) imageOptions.colorProfile = src.profile;
  const photoshopImage = await imaging.createImageDataFromBuffer(rgb, imageOptions);
  let image;
  try {
    const jpegBase64 = await imaging.encodeImageData({ imageData: photoshopImage, base64: true });
    if (typeof jpegBase64 !== "string" || !jpegBase64.length) {
      throw new Error("Photoshop could not encode the image for face/skin segmentation.");
    }
    image = document.createElement("img");
    await new Promise(function (resolve, reject) {
      image.onload = resolve;
      image.onerror = function () { reject(new Error("Photoshop could not prepare the image for face/skin segmentation.")); };
      image.src = "data:image/jpeg;base64," + jpegBase64;
    });
  } finally {
    if (photoshopImage && typeof photoshopImage.dispose === "function") photoshopImage.dispose();
  }

  const segmenter = await getSemanticSegmenter();
  const result = segmenter.segment(image);
  try {
    if (!result || !result.categoryMask) throw new Error("The semantic segmentation model did not return a category mask.");
    const categoryMask = result.categoryMask;
    return Core.semanticAreaMask(
      categoryMask.getAsUint8Array(), categoryMask.width, categoryMask.height, src.w, src.h, mode
    );
  } finally {
    if (result && typeof result.close === "function") result.close();
  }
}

// Current selection as 0..255 mask aligned to region R.
async function readSelection(doc, R) {
  const res = await imaging.getSelection({ documentID: doc.id, sourceBounds: rectOf(R) });
  const img = res.imageData;
  try {
    const w = img.width, h = img.height, c = img.components || 1;
    const d = await img.getData({ chunky: true });
    const sb = res.sourceBounds || rectOf(R), ox = sb.left - R.left, oy = sb.top - R.top;
    const is16 = (d instanceof Uint16Array), out = new Uint8Array(R.w * R.h);
    for (let y = 0; y < h; y++) {
      const Y = y + oy; if (Y < 0 || Y >= R.h) continue;
      for (let x = 0; x < w; x++) {
        const X = x + ox; if (X < 0 || X >= R.w) continue;
        let v = d[(y * w + x) * c];
        if (is16) v = Math.min(255, Math.round(v * 255 / 32768));
        out[Y * R.w + X] = v;
      }
    }
    return out;
  } finally {
    if (img && typeof img.dispose === "function") img.dispose();
  }
}

// Anything painted on the protect layer (alpha channel) is "keep untouched".
async function readProtect(doc, R) {
  const layer = findLayer(doc, function (l) { return l.name === PROTECT; });
  if (!layer) return null;
  try {
    const res = await imaging.getPixels({ documentID: doc.id, layerID: layer.id, sourceBounds: rectOf(R), colorSpace: "RGB", componentSize: 8 });
    const img = res.imageData;
    try {
      const w = img.width, h = img.height, c = img.components;
      const d = await img.getData({ chunky: true });
      if (c < 4) return null;
      const sb = res.sourceBounds || rectOf(R), ox = sb.left - R.left, oy = sb.top - R.top;
      const out = new Uint8Array(R.w * R.h);
      let count = 0;
      for (let y = 0; y < h; y++) {
        const Y = y + oy; if (Y < 0 || Y >= R.h) continue;
        for (let x = 0; x < w; x++) {
          const X = x + ox; if (X < 0 || X >= R.w) continue;
          if (d[(y * w + x) * 4 + 3] >= 24) { out[Y * R.w + X] = 255; count++; }
        }
      }
      return count ? out : null;
    } finally {
      if (img && typeof img.dispose === "function") img.dispose();
    }
  } catch (e) { return null; }       // empty layer / nothing painted yet
}

// RGBA patch -> pixel layer, in horizontal stripes so very large patches stay memory friendly.
async function writeRGBA(doc, layer, patch, R, profile, label) {
  const w = patch.w, h = patch.h;
  if (!patch.rgba || !w || !h) return;
  const rows = Math.max(32, Math.floor(4e6 / w));
  let first = true;
  for (let r0 = 0; r0 < h; r0 += rows) {
    const r1 = Math.min(h, r0 + rows);
    const slice = patch.rgba.slice(r0 * w * 4, r1 * w * 4);
    let any = false;
    for (let i = 3; i < slice.length; i += 4) { if (slice[i]) { any = true; break; } }
    if (!any) continue;
    const opts = { width: w, height: r1 - r0, components: 4, chunky: true, colorSpace: "RGB" };
    if (profile) opts.colorProfile = profile;
    const img = await imaging.createImageDataFromBuffer(slice, opts);
    try {
      await imaging.putPixels({
        documentID: doc.id, layerID: layer.id, imageData: img, replace: first,
        targetBounds: { left: R.left + patch.x, top: R.top + patch.y + r0 }, commandName: label
      });
      first = false;
    } finally {
      if (img && typeof img.dispose === "function") img.dispose();
    }
    await tick();
  }
}

async function createPatchLayer(doc, name, patch, R, profile, label) {
  const layer = await doc.createLayer({ name: name });
  try {
    await writeRGBA(doc, layer, patch, R, profile, label);
    return layer;
  } catch (e) {
    try { await layer.delete(); } catch (cleanupError) { console.log(cleanupError); }
    throw e;
  }
}

function uniqueName(doc, base) {
  const n = allLayers(doc, function (l) { return l.name.indexOf(base) === 0; }).length;
  return n ? base + " " + (n + 1) : base;
}

async function removePreview(doc) {
  const old = allLayers(doc, function (l) { return l.name.indexOf(PREVIEW) === 0; });
  for (let i = 0; i < old.length; i++) await old[i].delete();
}

/* ------------------------------------------------------------------ preview / remove */

async function run(mode) {
  const doc = activeDoc();
  if (!doc) { status("Open a photo first.", true); return; }
  if (String(doc.mode).toLowerCase().indexOf("rgb") < 0) { status("Please switch the document to RGB colour mode first (Image > Mode > RGB Color).", true); return; }
  if (!imaging || !imaging.getPixels) { status("This plugin needs Photoshop 2022 (version 23.3) or newer.", true); return; }
  savePrefs();
  const p = params(doc);
  status("Working...");

  await modal(mode === "apply" ? "Remove blemishes" : "Preview blemish spots", async function (ctx) {
    const report = function (v, label) { try { ctx.reportProgress({ value: v, commandName: label }); } catch (e) { /* older builds */ } };
    report(0.02, "Reading pixels");

    // 1. what to retouch, and where
    const target = p.merged ? null : pickTarget(doc);
    let region = { left: 0, top: 0, right: doc.width, bottom: doc.height };
    if (target) {
      const b = target.boundsNoEffects || target.bounds;
      region = inter(region, { left: Math.floor(b.left), top: Math.floor(b.top), right: Math.ceil(b.right), bottom: Math.ceil(b.bottom) });
    }
    const sel = selectionBounds(doc);
    if (sel) {
      const m = Math.round(p.maxSize * 3.5);        // context around the selection, so there is skin to copy from
      region = inter(region, { left: sel.left - m, top: sel.top - m, right: sel.right + m, bottom: sel.bottom + m });
      region = inter(region, { left: 0, top: 0, right: doc.width, bottom: doc.height });
    }
    if (region.right - region.left < 48 || region.bottom - region.top < 48) throw new Error("The area to retouch is too small.");

    // 2. read it (helper layers are hidden while the merged image is read)
    const hidden = [];
    if (!target) allLayers(doc, isGenerated).forEach(function (l) { if (l.visible) { l.visible = false; hidden.push(l); } });
    let src;
    try { src = await readRGB(doc, target, region); }
    finally { hidden.forEach(function (l) { l.visible = true; }); }
    const R = { left: src.left, top: src.top, w: src.w, h: src.h };
    const selMask = sel ? await readSelection(doc, R) : null;
    const protect = await readProtect(doc, R);
    if (target) state.targetId = target.id;

    // 3. Build the optional semantic face/skin mask, then detect only inside that region.
    let areaInfo = null;
    if (p.area !== "whole") {
      report(0.08, "Segmenting face and skin");
      await tick();
      areaInfo = await createSemanticAreaMask(src, p.area);
      if (p.area === "face" && areaInfo.facePixels === 0) {
        throw new Error("No face was detected. Choose Face + visible skin or Entire image, or use a clearer, larger face photo.");
      }
      if (p.area === "face-skin" && areaInfo.skinPixels === 0) {
        throw new Error("No visible skin region was detected. Choose Entire image or use a photo with a clearer person/skin region.");
      }
    }

    report(0.15, "Finding blemishes");
    await tick();
    const det = Core.detect(src.data, src.w, src.h, {
      sens: p.sens, maxSize: p.maxSize,
      autoSkin: p.area === "whole" ? p.autoSkin : false,
      areaMask: areaInfo ? areaInfo.mask : null,
      avoidShadows: p.avoidShadows, selMask: selMask, protect: protect
    });
    await removePreview(doc);
    const shadowCount = det.stats && det.stats.softShadow ? det.stats.softShadow : 0;
    if (!det.spots.length) {
      status(shadowCount
        ? "No likely blemishes found. Preserved " + shadowCount + " broad, soft shadow-like area(s). Try a higher Sensitivity if a real spot was missed."
        : "No blemishes found in the selected area at this sensitivity. Try moving Sensitivity up, or choose a larger detection area.", false);
      return;
    }

    // 4a. preview: pink overlay on a temporary layer
    if (mode === "preview") {
      const pv = Core.preview(det, {});
      const layer = await createPatchLayer(doc, PREVIEW, pv, R, src.profile, "Blemish preview");
      if (target) { try { doc.activeLayers = [target]; } catch (e) { /* keep going */ } }
      status("Preview ready: " + det.spots.length + " likely blemish area(s) shown in pink" +
        (p.area === "face" ? " on detected face skin." : p.area === "face-skin" ? " on detected face and visible body skin." : ".") +
        (areaInfo && p.area === "face-skin" && areaInfo.facePixels === 0 ? " No face was found; only visible body-skin regions were selected." : "") +
        (shadowCount ? " Preserved " + shadowCount + " soft shadow-like area(s)." : "") +
        " Protect anything you want to keep, then choose Remove blemishes.");
      return;
    }

    // 4b. heal into a new layer, so nothing is destructive
    report(0.35, "Healing");
    const res = await Core.heal(src.data, src.w, src.h, det, { strength: p.strength, selMask: selMask }, {
      progress: function (v) { report(0.35 + 0.55 * v, "Healing"); },
      cancelled: function () { return !!ctx.isCancelled; }
    });
    if (!res.count) { status("Found " + det.spots.length + " spot(s), but none had clean enough skin around them to fix safely (near hair, eyes or the edge of the face).", false); return; }
    report(0.93, "Writing result");
    const layer = await createPatchLayer(doc, uniqueName(doc, RESULT), res, R, src.profile, "Remove blemishes");
    status("Removed " + res.count + " blemish" + (res.count === 1 ? "" : "es") + " on the new layer \"" + layer.name + "\"" +
           (res.skipped ? " (" + res.skipped + " skipped: not enough clean skin around them)" : "") +
           ". Lower its opacity, or erase parts of it, to dial the effect down." +
           (areaInfo && p.area === "face-skin" && areaInfo.facePixels === 0 ? " No face was found; only visible body-skin regions were selected." : "") +
           (shadowCount ? " Preserved " + shadowCount + " soft shadow-like area(s)." : ""));
  });
}

/* ------------------------------------------------------------------ protect marks (moles, birthmarks) */

async function ensureProtectLayer(doc) {
  let l = findLayer(doc, function (x) { return x.name === PROTECT; });
  if (!l) l = await doc.createLayer({ name: PROTECT, opacity: 60 });
  l.visible = true;
  return l;
}

async function markSelection() {
  const doc = activeDoc();
  if (!doc) { status("Open a photo first.", true); return; }
  if (!selectionBounds(doc)) { status("First select the mole or birthmark (Elliptical Marquee or Lasso, hold Shift to add more), then press this button.", true); return; }
  const ok = await modal("Mark protected area", async function () {
    const prev = doc.activeLayers && doc.activeLayers.length ? doc.activeLayers[0] : null;
    if (prev && !isHelper(prev)) state.targetId = prev.id;
    const layer = await ensureProtectLayer(doc);
    await selectLayer(layer);
    await bp({
      _obj: "fill", using: { _enum: "fillContents", _value: "color" },
      color: { _obj: "RGBColor", red: 255, grain: 0, blue: 0 },
      opacity: { _unit: "percentUnit", _value: 100 }, mode: { _enum: "blendMode", _value: "normal" }
    });
    if (prev && !isHelper(prev)) await selectLayer(prev);
  });
  if (ok) status("Marked. Marked spots (and a small margin around them) will not be touched. You can add more at any time.");
}

async function paintMarks() {
  const doc = activeDoc();
  if (!doc) { status("Open a photo first.", true); return; }
  const ok = await modal("Prepare protect layer", async function () {
    const prev = doc.activeLayers && doc.activeLayers.length ? doc.activeLayers[0] : null;
    if (prev && !isHelper(prev)) state.targetId = prev.id;
    const layer = await ensureProtectLayer(doc);
    await selectLayer(layer);
    try {
      await bp({ _obj: "select", _target: [{ _ref: "paintbrushTool" }] });
      await bp({ _obj: "set", _target: [{ _ref: "color", _property: "foregroundColor" }], to: { _obj: "RGBColor", red: 255, grain: 0, blue: 0 } });
    } catch (e) { /* the user can pick the brush by hand */ }
  });
  if (ok) status("Paint over each mole / birthmark with the Brush (any size). Use Eraser to undo a mark. Afterwards click your photo layer again and run the plugin.");
}

async function clearMarks() {
  const doc = activeDoc();
  if (!doc) { status("Open a photo first.", true); return; }
  const list = allLayers(doc, function (l) { return l.name === PROTECT; });
  if (!list.length) { status("There are no marks to clear."); return; }
  const ok = await modal("Clear protect marks", async function () { for (let i = 0; i < list.length; i++) await list[i].delete(); });
  if (ok) status("Marks cleared.");
}

/* ------------------------------------------------------------------ start-up */

function init() {
  loadPrefs();
  initTabs();
  refreshLabels();
  ["sens", "size", "str"].forEach(function (id) {
    $(id).addEventListener("input", refreshLabels);
    $(id).addEventListener("change", function () { refreshLabels(); savePrefs(); });
  });
  ["merged", "skin", "shadows", "area"].forEach(function (id) { $(id).addEventListener("change", savePrefs); });
  $("btn-preview").addEventListener("click", function () { run("preview"); });
  $("btn-apply").addEventListener("click", function () { run("apply"); });
  $("btn-mark").addEventListener("click", function () { markSelection(); });
  $("btn-paint").addEventListener("click", function () { paintMarks(); });
  $("btn-clear").addEventListener("click", function () { clearMarks(); });
  status("Select a tab above. Remove blemishes stays available below.");
}
init();
