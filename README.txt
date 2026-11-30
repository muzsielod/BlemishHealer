BLEMISH HEALER for Photoshop  -  no AI, classic image processing only
Needs desktop Photoshop 2022 (v23.3) or newer, Windows or macOS.

INSTALL
 1. Double-click BlemishHealer.ccx - the Creative Cloud desktop app installs it.
    (Fallback: install "UXP Developer Tool" from the Creative Cloud app, enable developer mode in
     Photoshop > Settings > Plugins, then in the tool: Add Plugin > pick manifest.json > Load.)
 2. In Photoshop: Plugins > Blemish Healer.

USE
 - Work on an RGB photo, with the photo layer selected. Optional but best: select the skin first
   (Lasso / Quick Selection). The plugin then only works inside it, and faster.
 - Preview spots   -> pink overlay on a temporary layer shows what WOULD be removed.
 - Remove blemishes -> heals them into a new layer "Blemish removal" (lower its opacity or erase parts of it).
 - Sensitivity: higher = fainter spots (and more false hits). Max spot size: bigger things are left alone.
   Strength: how strongly the fix is blended in.
 - Moles & birthmarks to keep:
     * select them (Elliptical Marquee / Lasso, Shift to add more) and press "Mark selection as protected", or
     * press "Paint protect marks" and paint over them with a brush.
   Marked spots, plus a small margin, are never touched. "Clear all marks" removes the marks layer.

HOW IT WORKS (briefly)
 Finds spots that are redder / darker than the skin around them, ignores hair, eyes, lips, creases and anything
 too big. Each spot is then healed like Photoshop's Healing Brush: texture is copied from the best-matching clean
 skin nearby and blended in so tone and colour match at the edges.

LIMITS
 - Spots right at a hairline, eye, lip or the edge of the face are skipped on purpose (unsafe to guess).
 - Very faint spots may need a higher Sensitivity. Freckles are mostly left alone at the default.
 - Big areas (dark circles, rosacea, scars) are out of scope; use frequency separation or Camera Raw for those.
