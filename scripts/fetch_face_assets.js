"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const https = require("https");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const vendor = path.join(root, "vendor", "mediapipe");
const wasmOut = path.join(vendor, "wasm");
const SDK_VERSION = "0.10.35";
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite";
const MODEL_SHA256 = "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0";

function download(url, destination) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume();
        download(new URL(response.headers.location, url).toString(), destination).then(resolve, reject);
        return;
      }
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error("Download failed (" + response.statusCode + "): " + url));
        return;
      }
      const output = fs.createWriteStream(destination);
      response.pipe(output);
      output.on("finish", () => output.close(resolve));
      output.on("error", reject);
    });
    request.on("error", reject);
  });
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function main() {
  const cachedFiles = [
    path.join(vendor, "vision_bundle.cjs"),
    path.join(wasmOut, "vision_wasm_internal.js"),
    path.join(wasmOut, "vision_wasm_internal.wasm"),
    path.join(wasmOut, "vision_wasm_nosimd_internal.js"),
    path.join(wasmOut, "vision_wasm_nosimd_internal.wasm"),
    path.join(vendor, "LICENSE-2.0.txt")
  ];
  const cachedModel = path.join(vendor, "selfie_multiclass_256x256.tflite");
  if (cachedFiles.every((file) => fs.existsSync(file)) &&
      fs.existsSync(cachedModel) && sha256(cachedModel) === MODEL_SHA256) return;

  fs.mkdirSync(wasmOut, { recursive: true });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "blemish-healer-mediapipe-"));
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const install = spawnSync(npm, [
    "install", "--prefix", temp, "--no-save", "--ignore-scripts", "--no-audit", "--no-fund",
    "@mediapipe/tasks-vision@" + SDK_VERSION
  ], { encoding: "utf8", shell: process.platform === "win32" });
  if (install.status !== 0) {
    throw new Error("Could not install pinned MediaPipe build assets. " + (install.stderr || install.stdout || ""));
  }

  const packageDir = path.join(temp, "node_modules", "@mediapipe", "tasks-vision");
  const required = [
    ["vision_bundle.cjs", path.join(vendor, "vision_bundle.cjs")],
    ["wasm/vision_wasm_internal.js", path.join(wasmOut, "vision_wasm_internal.js")],
    ["wasm/vision_wasm_internal.wasm", path.join(wasmOut, "vision_wasm_internal.wasm")],
    ["wasm/vision_wasm_nosimd_internal.js", path.join(wasmOut, "vision_wasm_nosimd_internal.js")],
    ["wasm/vision_wasm_nosimd_internal.wasm", path.join(wasmOut, "vision_wasm_nosimd_internal.wasm")]
  ];
  for (const [source, destination] of required) {
    const from = path.join(packageDir, source);
    if (!fs.existsSync(from)) throw new Error("Pinned MediaPipe package is missing " + source);
    fs.copyFileSync(from, destination);
  }

  const modelPath = path.join(vendor, "selfie_multiclass_256x256.tflite");
  if (!fs.existsSync(modelPath) || sha256(modelPath) !== MODEL_SHA256) {
    fs.rmSync(modelPath, { force: true });
    return download(MODEL_URL, modelPath).then(() => {
      const actual = sha256(modelPath);
      if (actual !== MODEL_SHA256) throw new Error("Selfie Multiclass model SHA-256 mismatch: " + actual);
      return mainLicense();
    });
  }
  return mainLicense();
}

function mainLicense() {
  const licensePath = path.join(vendor, "LICENSE-2.0.txt");
  if (fs.existsSync(licensePath) && fs.statSync(licensePath).size > 10000) return;
  return download("https://www.apache.org/licenses/LICENSE-2.0.txt", licensePath).then(() => {
    if (fs.statSync(licensePath).size < 10000) throw new Error("Apache 2.0 license download was incomplete.");
  });
}

Promise.resolve().then(main).then(() => {
  console.log("Pinned MediaPipe " + SDK_VERSION + " runtime and semantic skin model are ready.");
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
