"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const outputDir = path.join(root, "dist");
const outputFile = path.join(outputDir, "BlemishHealer.ccx");
const runtimeFiles = [
  "manifest.json", "index.html", "index.js", "core.js",
  "icons/plugin-dark.svg", "icons/plugin-light.svg", "icons/panel-dark.svg", "icons/panel-light.svg",
  "vendor/mediapipe/ATTRIBUTION.md", "vendor/mediapipe/LICENSE-2.0.txt",
  "vendor/mediapipe/vision_bundle.cjs",
  "vendor/mediapipe/wasm/vision_wasm_internal.js", "vendor/mediapipe/wasm/vision_wasm_internal.wasm",
  "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.js", "vendor/mediapipe/wasm/vision_wasm_nosimd_internal.wasm",
  "vendor/mediapipe/selfie_multiclass_256x256.tflite"
];

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosDate, dosTime };
}

function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name.replace(/\\/g, "/"), "utf8");
    const data = entry.data;
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const stamp = dosDateTime(entry.date);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(stamp.dosTime, 10);
    local.writeUInt16LE(stamp.dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(stamp.dosTime, 12);
    central.writeUInt16LE(stamp.dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(localOffset, 42);
    name.copy(central, 46);
    centralParts.push(central);
    localOffset += local.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const localData = Buffer.concat(localParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(localData.length, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([localData, centralDirectory, end]);
}

function main() {
  const setup = spawnSync(process.execPath, [path.join(root, "scripts", "fetch_face_assets.js")], {
    cwd: root, encoding: "utf8", stdio: "inherit"
  });
  if (setup.status !== 0) throw new Error("Could not prepare the offline face/skin segmentation assets.");

  const entries = runtimeFiles.map((name) => {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) throw new Error("Missing runtime file: " + name);
    const stat = fs.statSync(file);
    return { name, data: fs.readFileSync(file), date: stat.mtime };
  });

  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  if (manifest.manifestVersion !== 5 || manifest.host.app !== "PS" || manifest.main !== "index.html" ||
      typeof manifest.id !== "string" || !manifest.id.trim() || typeof manifest.version !== "string") {
    throw new Error("manifest.json is not a distributable Photoshop UXP manifest v5.");
  }
  const declaredIcons = (manifest.icons || []).concat(
    ...(manifest.entrypoints || []).map((entrypoint) => entrypoint.icons || [])
  );
  for (const icon of declaredIcons) {
    if (!icon.path || !runtimeFiles.includes(icon.path)) {
      throw new Error("Manifest icon is missing from the CCX runtime file list: " + (icon.path || "(no path)"));
    }
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const zip = buildZip(entries);
  fs.writeFileSync(outputFile, zip);
  console.log("Created " + path.relative(root, outputFile) + " (" + zip.length + " bytes).");
}

main();
