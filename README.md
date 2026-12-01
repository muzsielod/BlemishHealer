# Blemish Healer 1.7.1 for Photoshop

A Photoshop retouching panel with a classical blemish-detection and healing engine. Version 1.7 adds three **Detection area** modes: **Face only**, **Face + visible skin**, and **Entire image**. Face/skin modes use an offline semantic segmentation model bundled in the plugin; all image processing runs locally in Photoshop.

**Requirements:** desktop Photoshop 2022 (23.3) or newer, on Windows or macOS. RGB documents are required.

## Install

1. Open the repository's **Actions** tab and select the latest successful **Tests and CCX package** workflow run for the version you want.
2. Download the `BlemishHealer-CCX` artifact and extract `BlemishHealer.ccx`.
3. Close Photoshop if it is open, then double-click the `.ccx` file. Creative Cloud Desktop should ask to install the local plugin. Review the prompt and choose **Install**.
4. Reopen Photoshop and choose **Plugins → Blemish Healer**. This installs the packaged plugin for normal use; Developer Mode and the UXP Developer Tool's **Load** action are only for development.

The workflow builds the installer from the exact tested source and includes the MediaPipe runtime, WebAssembly files, semantic skin model, license notices, and theme-aware Photoshop UXP icons. The installed CCX is self-contained and does not download assets when the plugin runs.

### Development fallback

1. Install **UXP Developer Tool** from the Creative Cloud desktop app.
2. From the repository root, run `node scripts/fetch_face_assets.js` to prepare the pinned offline model/runtime files.
3. Start Photoshop and UXP Developer Tool.
4. Choose **Add Plugin**, select this repository's `manifest.json`, then use the plugin row's **Load** action.
5. To create a package with Adobe's tool, choose **Package** from that plugin row's actions menu and select an output folder.

## Use

The panel is split into three tabs: **Detect**, **Protect**, and **Retouch**. The active tab's content scrolls vertically when the panel is too short to show all its controls. **Remove blemishes** and the status message remain in a fixed footer, so the main action is always reachable.

1. Open an RGB photo and select the photo layer you want to retouch. Enable **Analyse all visible layers** when you want to analyse the visible composite instead.
2. In **Detect**, choose a **Detection area**:
   - **Face only** — retouch only pixels classified as face skin. Supports multiple people in the image.
   - **Face + visible skin** — retouch face skin and visible body skin (such as necks, arms and hands) classified by the model.
   - **Entire image** — keeps the existing unrestricted detection behaviour. This is the default.
3. Optionally select the area with Lasso or Quick Selection. The plugin limits the analysis and result to that selection, with a little context retained around it for matching.
4. Adjust **Sensitivity** and **Maximum blemish size**, then click **Preview detected areas**. In face/skin modes, preview and healing are both clipped to the semantic mask; donor patches are also selected from inside that mask.
5. In **Protect**, protect any moles, birthmarks or shadows you want to keep. By default, **Preserve soft natural shadows** already filters many broad nose and ear shadows.
6. In **Retouch**, adjust **Retouch strength**, then click the always-visible **Remove blemishes** button in the footer.
7. The correction is written to a new **Blemish removal** layer. Reduce its opacity or erase parts of it to fine-tune the result.

Face/skin segmentation is performed on-device using the bundled MediaPipe Selfie Multiclass model. To support Photoshop UXP builds with incomplete 2D canvas APIs, the plugin converts its downscaled pixel buffer through Photoshop's Imaging API into a JPEG-backed HTML image element before passing it to MediaPipe; it does not rely on `canvas.getContext('2d')` or `createImageData`. **Face only** uses the model's face-skin class; **Face + visible skin** uses both face-skin and body-skin classes. Hair, clothing and accessories are excluded by the semantic labels. The model supports multiple people but is optimized for people/selfie imagery; small, distant, occluded or unusual subjects may be segmented imperfectly. Always inspect the preview. If Face only finds no face, or Face + visible skin finds no skin region, the plugin stops safely rather than silently switching to Entire image. Choose a wider mode if the mask is incomplete.

The panel text follows Photoshop's selected UI theme, so it remains light on dark themes and dark on light themes for contrast. Tabs can be changed with the mouse or the left/right arrow keys when a tab has keyboard focus. The plugin remembers the last active tab, each tab's scroll position, and the selected detection area between panel sessions.

### Keep moles and birthmarks

- Select the area with the Elliptical Marquee or Lasso and click **Protect selected area**, or
- Click **Paint protection marks** and paint over the areas to keep on the red helper layer.
- Click **Clear protection marks** to remove the protection layer.

Protected areas and a small surrounding margin are excluded from both detection and donor sampling.

By default, the detector also preserves broad, low-chroma tonal gradients that resemble soft cast shadows (for example around the nose or ear). This is a conservative heuristic, not semantic face understanding: unusually large, dark, low-colour-contrast blemishes may also be left alone. Turn off **Preserve soft natural shadows** to restore the previous detection behaviour for a specific edit.

## Settings

| Setting | Effect |
|---|---|
| Detection area | Face only uses face-skin segmentation; Face + visible skin uses face-skin and body-skin; Entire image preserves the previous unrestricted mode. |
| Sensitivity | Higher values detect fainter spots, with more false positives. Preview before applying. |
| Max spot size | Sets the largest blemish diameter to touch. Larger moles, shadows and birthmarks are left alone. |
| Strength | Controls how strongly the correction is blended into the result layer. |
| Use all visible layers | Analyses the visible composite. Blemish Healer's own helper and result layers are temporarily excluded to prevent re-processing its previous output. |
| Only touch skin-coloured areas | Uses the existing conservative skin-colour gate in Entire image mode. Semantic face/skin modes rely on the model's face/body-skin classes instead. |
| Preserve soft natural shadows | Skips broad, smooth, low-colour-contrast dark regions that resemble cast shadows. Compact dark spots remain eligible. |

## How it works

The classical detector compares local green-channel brightness and red/green colour ratio against a nearby skin-colour background. Donor selection compares local luminance texture and the direction/strength of the surrounding skin's illumination gradient. This helps avoid patches that have similar grain but sit under noticeably different light falloff, especially around cheek and jaw contours. It uses connected candidate regions, size and shape filters, local contrast checks, skin-context checks, and protected-area masks. For each accepted spot it searches for a nearby clean skin patch, matches the boundary colour, and blends the fill with a feathered mask.

When a face/skin area is selected, the bundled MediaPipe Tasks Vision 0.10.35 runtime and Selfie Multiclass 256×256 model produce a semantic category mask. The core detector, preview overlay, donor search and final healing alpha are all constrained to the selected category mask. The model and WebAssembly runtime are included in the CCX; no model, script, WASM or image is downloaded at plugin runtime.

The SDK version is pinned to 0.10.35. Google's maintainer stated on June 10, 2026 that the then-current Web SDK did not include telemetry. Do not silently upgrade this dependency without rechecking its privacy behaviour. Source images are not uploaded by Blemish Healer.

## Build and test

Node.js 20 or newer is recommended. From the repository root:

```sh
node scripts/fetch_face_assets.js
node tests/test_core.js
node tests/test_ui.js
node tests/test_package.js
node scripts/package.js
```

The asset setup script downloads the pinned MediaPipe package and the official semantic model, verifies the model SHA-256, and stores them under `vendor/mediapipe`. The package script includes those assets and their Apache 2.0 notices in `dist/BlemishHealer.ccx`. The GitHub Actions workflow runs the regression tests on Windows and Ubuntu and uploads a fresh CCX build as an artifact.

## Limits

- RGB colour mode only; other Photoshop colour modes are refused.
- Face/skin segmentation is optimized for people imagery and can miss small, distant, occluded or unusual subjects. Preview before applying.
- Hairlines, eyes, lips, face edges and areas without enough clean surrounding skin are deliberately skipped rather than guessed.
- Freckles may be preserved at default sensitivity; faint spots may require a higher setting.
- Large shadows, scars, rosacea and broad tonal variation are outside the tool's scope.
- Automated tests cover synthetic inputs and package structure. Actual segmentation performance and CCX installation must still be checked in Photoshop/Creative Cloud on the target machine before production use.

## Disclaimer

**Development status and validation.** Blemish Healer is under development. The detection heuristics, face/skin segmentation, donor-patch selection, and Photoshop UXP integration are not comprehensively validated across all portraits, skin tones, image conditions, Photoshop versions, or computers. Synthetic tests and successful packaging do not establish reliable results in a user's production Photoshop environment.

**Image safety.** Segmentation and blemish detection can miss real features or misclassify freckles, moles, birthmarks, shadows, hair, clothing, or other image regions. Always inspect the preview, protection masks, and final layer at full resolution. Work on copies and preserve the original image. Do not use the output as medical, forensic, identity, or other consequential evidence.

**No warranty or liability.** This software is provided “AS IS”, without warranties or guarantees of any kind. To the fullest extent permitted by applicable law, the author and contributors disclaim responsibility and liability for loss or damage arising from its installation, use, misuse, failure, or inability to operate, including damage to computers, Photoshop installations, documents, photographs, data, or other products. Nothing in this notice excludes liability that cannot lawfully be excluded.

**Reuse and licensing.** Reuse, modification, and redistribution of the project's original code must comply with the repository's `LICENSE`. Bundled MediaPipe SDK and model assets remain under Apache License 2.0 as described in `vendor/mediapipe/ATTRIBUTION.md`; other third-party material remains subject to its own notices and terms. Do not assume that the project's license replaces or overrides third-party licenses.

## License

Original Blemish Healer source code and project-authored build/documentation files are licensed under **GNU GPL-2.0-or-later**; see `LICENSE`. The bundled MediaPipe Tasks Vision SDK and Selfie Multiclass model remain under **Apache License 2.0**, as documented in `vendor/mediapipe/ATTRIBUTION.md`. Other third-party assets and dependencies retain their own licenses and notices.
