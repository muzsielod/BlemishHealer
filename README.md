# Blemish Healer 1.6.0 for Photoshop

A non-AI, classical image-processing retouching panel for Photoshop. It detects small red or dark blemishes, previews the proposed areas, and writes the correction to a separate layer so the original photo stays untouched.

**Requirements:** desktop Photoshop 2022 (23.3) or newer, on Windows or macOS. RGB documents are required.

## Install

1. Open the repository's **Actions** tab and select the latest successful **Tests and CCX package** workflow run for the version you want.
2. Download the `BlemishHealer-CCX` artifact and extract `BlemishHealer.ccx`.
3. Close Photoshop if it is open, then double-click the `.ccx` file. Creative Cloud Desktop should ask to install the local plugin. Review the prompt and choose **Install**.
4. Reopen Photoshop and choose **Plugins → Blemish Healer**. This installs the packaged plugin for normal use; Developer Mode and the UXP Developer Tool's **Load** action are only for development.

The workflow builds the installer from the exact tested source, includes the theme-aware plugin and panel icons required by Photoshop UXP, and uploads it as an artifact. For a local package, use the development fallback below and choose **Package** in Adobe UXP Developer Tool.

### Development fallback

1. Install **UXP Developer Tool** from the Creative Cloud desktop app.
2. Start Photoshop and UXP Developer Tool.
3. Choose **Add Plugin**, select this repository's `manifest.json`, then use the plugin row's **Load** action.
4. To create a package with Adobe's tool, choose **Package** from that plugin row's actions menu and select an output folder.

## Use

The panel is split into three tabs: **Detect**, **Protect**, and **Retouch**. The active tab's content scrolls vertically when the panel is too short to show all its controls. **Remove blemishes** and the status message remain in a fixed footer, so the main action is always reachable.

1. Open an RGB photo and select the photo layer you want to retouch. Enable **Analyse all visible layers** when you want to analyse the visible composite instead.
2. Optionally select the skin first with Lasso or Quick Selection. The plugin limits the analysis and result to that selection, with a little context retained around it for matching.
3. In **Detect**, adjust **Sensitivity** and **Maximum blemish size**, then click **Preview detected areas**. The temporary pink overlay shows what the detector proposes.
4. In **Protect**, protect any moles, birthmarks or shadows you want to keep. By default, **Preserve soft natural shadows** already filters many broad nose and ear shadows.
5. In **Retouch**, adjust **Retouch strength**, then click the always-visible **Remove blemishes** button in the footer.
6. The correction is written to a new **Blemish removal** layer. Reduce its opacity or erase parts of it to fine-tune the result.

The panel text follows Photoshop's selected UI theme, so it remains light on dark themes and dark on light themes for contrast. Tabs can be changed with the mouse or the left/right arrow keys when a tab has keyboard focus. The plugin remembers the last active tab and each tab's scroll position between panel sessions.

### Keep moles and birthmarks

- Select the area with the Elliptical Marquee or Lasso and click **Protect selected area**, or
- Click **Paint protection marks** and paint over the areas to keep on the red helper layer.
- Click **Clear protection marks** to remove the protection layer.

Protected areas and a small surrounding margin are excluded from both detection and donor sampling.

By default, the detector also preserves broad, low-chroma tonal gradients that resemble soft cast shadows (for example around the nose or ear). This is a conservative heuristic, not semantic face understanding: unusually large, dark, low-colour-contrast blemishes may also be left alone. Turn off **Preserve soft natural shadows** to restore the previous detection behaviour for a specific edit.

## Settings

| Setting | Effect |
|---|---|
| Sensitivity | Higher values detect fainter spots, with more false positives. Preview before applying. |
| Max spot size | Sets the largest blemish diameter to touch. Larger moles, shadows and birthmarks are left alone. |
| Strength | Controls how strongly the correction is blended into the result layer. |
| Use all visible layers | Analyses the visible composite. Blemish Healer's own helper and result layers are temporarily excluded to prevent re-processing its previous output. |
| Only touch skin-coloured areas | Uses a conservative skin-colour gate to avoid hair, clothing and background. |
| Preserve soft natural shadows | Skips broad, smooth, low-colour-contrast dark regions that resemble cast shadows. Compact dark spots remain eligible. |

## How it works

The detector compares local green-channel brightness and red/green colour ratio against a nearby skin-colour background. Donor selection compares local luminance texture and the direction/strength of the surrounding skin's illumination gradient. This helps avoid patches that have similar grain but sit under noticeably different light falloff, especially around cheek and jaw contours. It uses connected candidate regions, size and shape filters, local contrast checks, skin-context checks, and protected-area masks. For each accepted spot it searches for a nearby clean skin patch, matches the boundary colour, and blends the fill with a feathered mask.

There is no AI model, cloud processing, telemetry, or network access.

## Build and test

Node.js 20 or newer is recommended. From the repository root:

```sh
node tests/test_core.js
node tests/test_package.js
node scripts/package.js
```

The package script writes `dist/BlemishHealer.ccx`. It includes the panel runtime files and all four theme-aware icon assets declared by the manifest. The GitHub Actions workflow runs the regression tests on Windows and Ubuntu and uploads a fresh CCX build as an artifact.

## Limits

- RGB colour mode only; other Photoshop colour modes are refused.
- Hairlines, eyes, lips, face edges and areas without enough clean surrounding skin are deliberately skipped rather than guessed.
- Freckles may be preserved at default sensitivity; faint spots may require a higher setting.
- Large shadows, scars, rosacea and broad tonal variation are outside the tool's scope.
- Automated tests cover synthetic inputs and package structure. Always inspect the preview and test the installer in your own Photoshop/Creative Cloud installation before using it on production work.
