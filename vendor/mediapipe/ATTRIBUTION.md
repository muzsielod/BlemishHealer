# Third-party notices

Blemish Healer 1.7 bundles the following offline image-segmentation assets:

- **MediaPipe Tasks Vision Web SDK 0.10.35** by Google LLC, distributed under the Apache License 2.0. The package runtime is copied from the exact pinned npm release at build time.
- **MediaPipe Selfie Multiclass 256×256 model** by Google LLC, distributed under the Apache License 2.0. The model predicts six semantic classes: background, hair, body-skin, face-skin, clothes, and others. The model is used only for local face/skin region segmentation.

Upstream references:

- SDK: https://www.npmjs.com/package/@mediapipe/tasks-vision
- SDK package version: https://registry.npmjs.org/@mediapipe/tasks-vision/0.10.35
- Model: https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite
- Model card: https://storage.googleapis.com/mediapipe-assets/Model%20Card%20Multiclass%20Segmentation.pdf
- License: https://www.apache.org/licenses/LICENSE-2.0

The package build downloads these pinned assets and places them inside the CCX. The installed plugin does not download models, WASM, scripts, or images at runtime. Image processing and segmentation run locally in Photoshop. The SDK version is pinned to 0.10.35; Google's June 10, 2026 maintainer clarification stated that the then-current Web SDK did not include telemetry (https://github.com/google-ai-edge/mediapipe/issues/6306). Do not silently upgrade this dependency without rechecking its privacy behavior.

The build script verifies the model file against SHA-256:
`c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0`.
