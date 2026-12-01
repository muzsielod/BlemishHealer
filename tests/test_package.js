"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const root = path.resolve(__dirname, "..");
const build = spawnSync(process.execPath, [path.join(root, "scripts", "package.js")], {
  cwd: root, encoding: "utf8"
});
assert.strictEqual(build.status, 0, build.stderr || build.stdout);

const packagePath = path.join(root, "dist", "BlemishHealer.ccx");
assert(fs.existsSync(packagePath), "CCX output must exist");
const zip = fs.readFileSync(packagePath);
assert.strictEqual(zip.readUInt32LE(0), 0x04034b50, "CCX must be a ZIP archive");

const files = new Map();
let offset = 0;
while (offset + 4 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
  const method = zip.readUInt16LE(offset + 8);
  const compressedSize = zip.readUInt32LE(offset + 18);
  const fileSize = zip.readUInt32LE(offset + 22);
  const expectedCrc = zip.readUInt32LE(offset + 14);
  const nameLength = zip.readUInt16LE(offset + 26);
  const extraLength = zip.readUInt16LE(offset + 28);
  const nameStart = offset + 30;
  const name = zip.toString("utf8", nameStart, nameStart + nameLength);
  const dataStart = nameStart + nameLength + extraLength;
  const compressed = zip.subarray(dataStart, dataStart + compressedSize);
  const data = method === 8 ? zlib.inflateRawSync(compressed) : compressed;
  assert.strictEqual(data.length, fileSize, name + " size must match");
  assert.strictEqual(crc32(data), expectedCrc, name + " CRC must match");
  assert(!files.has(name), "CCX must not contain duplicate paths: " + name);
  files.set(name, data);
  offset = dataStart + compressedSize;
}
assert(offset + 4 <= zip.length && zip.readUInt32LE(offset) === 0x02014b50, "CCX must contain a ZIP central directory");

for (const name of [
  "manifest.json", "index.html", "index.js", "core.js",
  "icons/plugin-dark.svg", "icons/plugin-light.svg", "icons/panel-dark.svg", "icons/panel-light.svg",
  "vendor/mediapipe/ATTRIBUTION.md", "vendor/mediapipe/LICENSE-2.0.txt",
  "vendor/mediapipe/vision_bundle.js",
  "vendor/mediapipe/wasm/vision_wasm_internal.js", "vendor/mediapipe/wasm/vision_wasm_internal.wasm",
  "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.js", "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.wasm",
  "vendor/mediapipe/selfie_multiclass_256x256.tflite"
]) {
  assert(files.has(name), "CCX must contain " + name);
}
const manifest = JSON.parse(files.get("manifest.json").toString("utf8"));
assert.strictEqual(manifest.host.app, "PS");
assert.strictEqual(manifest.main, "index.html");
assert.strictEqual(manifest.manifestVersion, 5);
assert.strictEqual(manifest.id, "com.local.blemishhealer");
assert.strictEqual(manifest.version, "1.7.0");
assert(Array.isArray(manifest.icons) && manifest.icons.length >= 2, "manifest must declare plugin-list icons");
assert(Array.isArray(manifest.entrypoints[0].icons) && manifest.entrypoints[0].icons.length >= 2, "panel entrypoint must declare toolbar icons");
for (const icon of manifest.icons.concat(manifest.entrypoints[0].icons)) {
  assert(files.has(icon.path), "CCX must include the icon referenced by " + icon.path);
  assert(icon.width > 0 && icon.height > 0, "icon dimensions must be positive");
  assert(files.get(icon.path).toString("utf8").includes("<svg"), icon.path + " must contain SVG artwork");
}
assert(manifest.entrypoints[0].icons.some((icon) => icon.width === 23 && icon.height === 23), "Photoshop panel icon should be 23x23 logical pixels");
const model = files.get("vendor/mediapipe/selfie_multiclass_256x256.tflite");
assert.strictEqual(model.length, 16371837, "bundled semantic segmentation model size must match the pinned asset");
assert.strictEqual(
  crypto.createHash("sha256").update(model).digest("hex"),
  "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0",
  "bundled semantic segmentation model must match the verified upstream model"
);
assert(files.get("vendor/mediapipe/LICENSE-2.0.txt").toString("utf8").includes("Apache License"));
assert(files.get("vendor/mediapipe/ATTRIBUTION.md").toString("utf8").includes("@mediapipe/tasks-vision"));
assert(files.get("vendor/mediapipe/vision_bundle.js").length > 100000, "MediaPipe JS runtime should be bundled");
assert(files.get("vendor/mediapipe/wasm/vision_wasm_internal.wasm").length > 1000000, "SIMD WASM runtime should be bundled");
assert(files.get("vendor/mediapipe/wasm/vision_wasm_nosimd_internal.wasm").length > 1000000, "non-SIMD WASM fallback should be bundled");
assert(files.get("vendor/mediapipe/wasm/vision_wasm_internal.js").length > 10000, "SIMD WASM loader should be bundled");
assert(files.get("vendor/mediapipe/wasm/vision_wasm_nosimd_internal.js").length > 10000, "non-SIMD WASM loader should be bundled");

console.log("Blemish Healer CCX package tests passed.");
