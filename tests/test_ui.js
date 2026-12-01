"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const js = fs.readFileSync(path.join(root, "index.js"), "utf8");

assert(html.includes("--uxp-host-text-color"), "panel should use Photoshop's theme-aware text colour");
assert(html.includes("--uxp-host-background-color"), "panel should use Photoshop's theme-aware background");
assert(html.includes("Preserve soft natural shadows"), "panel should explain the shadow guard");
assert(/<sp-checkbox id="shadows" checked>/.test(html), "soft shadow preservation should be on by default");
assert(html.includes("Preview before applying"), "panel should make preview-first workflow clear");
assert(html.includes("Retouch strength"), "panel should group strength with the final retouch step");
assert(/<select id="area">/.test(html), "panel should expose a detection-area selector");
assert(/<option value="face">Face only<\/option>/.test(html), "face-only mode should be available");
assert(/<option value="face-skin">Face \+ visible skin<\/option>/.test(html), "face plus visible skin mode should be available");
assert(/<option value="whole" selected>Entire image<\/option>/.test(html), "entire-image mode should remain the compatibility default");

const tabs = Array.from(html.matchAll(/<button[^>]*id="(tab-[^"]+)"[^>]*role="tab"/g)).map((m) => m[1]);
assert.deepStrictEqual(tabs, ["tab-detection", "tab-protection", "tab-retouch"], "the panel should have three focused tabs");
assert(html.includes('id="panel-scroll"'), "the tab content should have its own scroll container");
assert(/overflow-y:\s*auto/.test(html), "the panel content should scroll vertically when it exceeds the available height");
assert(/min-height:\s*0/.test(html), "the flex scroll container should be allowed to shrink inside the panel");

const scrollStart = html.indexOf('<main id="panel-scroll">');
const scrollEnd = html.indexOf("</main>", scrollStart);
const footerStart = html.indexOf("<footer", scrollEnd);
const applyButton = html.indexOf('id="btn-apply"');
assert(scrollStart >= 0 && scrollEnd > scrollStart, "tab content should be wrapped in a main scroll region");
assert(footerStart > scrollEnd && applyButton > footerStart, "the Apply action should stay outside the scroll region in the fixed footer");

const buttons = Array.from(html.matchAll(/<sp-button[^>]*id="([^"]+)"/g)).map((m) => m[1]);
assert.strictEqual(buttons[0], "btn-preview", "preview should be the first action");
assert.strictEqual(buttons[buttons.length - 1], "btn-apply", "Remove blemishes must remain the final action");
assert.strictEqual(buttons.filter((id) => id === "btn-apply").length, 1, "there should be one apply action");

assert(js.includes("function activateTab(selectedTab)"), "the tab selection handler should be present");
assert(js.includes('localStorage.getItem("bh.panelTab")'), "the last active tab should be restored");
assert(js.includes('localStorage.setItem("bh.panelTab"'), "the active tab should be persisted");
assert(js.includes('localStorage.getItem("bh.panelScroll." + activeTabId)'), "each tab should restore its own scroll position");
assert(js.includes('localStorage.setItem("bh.panelScroll." + activeTabId'), "each tab should persist its own scroll position");
assert(js.includes('scroller.addEventListener("scroll", storeTabState)'), "scroll changes should be persisted");
assert(!/if \(scroller\) scroller\.scrollTop = 0;/.test(js), "switching tabs should not always reset the scroll position");
assert(js.includes('"ArrowRight"') && js.includes('"ArrowLeft"'), "tabs should support left/right keyboard navigation");
assert(js.includes('avoidShadows: !!$("shadows").checked'), "the shadow preference must reach detection");
assert(js.includes('localStorage.getItem("bh.avoidShadows")'), "the shadow preference should be restored");
assert(js.includes('localStorage.setItem("bh.avoidShadows"'), "the shadow preference should be saved");
assert(js.includes('localStorage.getItem("bh.area")'), "the selected detection area should be restored");
assert(js.includes('localStorage.setItem("bh.area"'), "the selected detection area should be saved");
assert(js.includes('["merged", "skin", "shadows", "area"]'), "all detection controls should persist on change");
assert(js.includes("function createSemanticAreaMask(src, mode)"), "face/skin modes should build a semantic mask");
assert(js.includes("FilesetResolver.forVisionTasks(wasmUrl)"), "the segmenter must load its bundled local WASM runtime");
assert(js.includes("ImageSegmenter.createFromOptions"), "face/skin modes should use the bundled segmentation model");
assert(js.includes("imaging.createImageDataFromBuffer(rgb, imageOptions)"), "segmentation input should be created through Photoshop Imaging API");
assert(js.includes("imaging.encodeImageData({ imageData: photoshopImage, base64: true })"), "segmentation input should use Photoshop's supported image encoding bridge");
assert(js.includes('document.createElement("img")'), "MediaPipe should receive an HTML image element in UXP");
assert(js.includes("segmenter.segment(image)"), "MediaPipe should segment the encoded image element");
assert(!/getContext\\(["']2d["']\\)/.test(js), "face/skin segmentation must not depend on an incomplete UXP 2D canvas context");
assert(!js.includes("context.createImageData"), "face/skin segmentation must not call unsupported canvas createImageData");
assert(js.includes("Core.semanticAreaMask("), "segmentation labels should map to the tested semantic region mask");
assert(js.includes("areaMask: areaInfo ? areaInfo.mask : null"), "the semantic mask must constrain core detection");
assert(js.includes("autoSkin: p.area === \"whole\" ? p.autoSkin : false"), "semantic skin labels should not be re-gated by the old skin-colour heuristic");
assert(!/https?:\/\//.test(js), "runtime segmentation must not depend on network URLs");

console.log("Blemish Healer UI tests passed.");
