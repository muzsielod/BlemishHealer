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

const buttons = Array.from(html.matchAll(/<sp-button[^>]*id="([^"]+)"/g)).map((m) => m[1]);
assert.strictEqual(buttons[0], "btn-preview", "preview should be the first action");
assert.strictEqual(buttons[buttons.length - 1], "btn-apply", "Remove blemishes must be the final button");
assert.strictEqual(buttons.filter((id) => id === "btn-apply").length, 1, "there should be one apply action");

assert(js.includes('avoidShadows: !!$("shadows").checked'), "the shadow preference must reach detection");
assert(js.includes('localStorage.getItem("bh.avoidShadows")'), "the shadow preference should be restored");
assert(js.includes('localStorage.setItem("bh.avoidShadows"'), "the shadow preference should be saved");
assert(js.includes('["merged", "skin", "shadows"]'), "all detection toggles should persist on change");

console.log("Blemish Healer UI tests passed.");
