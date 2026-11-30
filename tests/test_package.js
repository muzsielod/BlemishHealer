"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { spawnSync } = require("child_process");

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
  const nameLength = zip.readUInt16LE(offset + 26);
  const extraLength = zip.readUInt16LE(offset + 28);
  const nameStart = offset + 30;
  const name = zip.toString("utf8", nameStart, nameStart + nameLength);
  const dataStart = nameStart + nameLength + extraLength;
  const compressed = zip.subarray(dataStart, dataStart + compressedSize);
  const data = method === 8 ? zlib.inflateRawSync(compressed) : compressed;
  assert.strictEqual(data.length, fileSize, name + " size must match");
  files.set(name, data);
  offset = dataStart + compressedSize;
}

for (const name of ["manifest.json", "index.html", "index.js", "core.js",\n  "icons/plugin-dark.svg", "icons/plugin-light.svg",\n  "icons/panel-dark.svg", "icons/panel-light.svg"]) {
  assert(files.has(name), "CCX must contain " + name);
}
const manifest = JSON.parse(files.get("manifest.json").toString("utf8"));
assert.strictEqual(manifest.host.app, "PS");
assert.strictEqual(manifest.main, "index.html");
assert.strictEqual(manifest.version, "1.4.0");
console.log("Blemish Healer CCX package tests passed.");
