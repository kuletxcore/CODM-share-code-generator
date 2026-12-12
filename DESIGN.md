# DESIGN.md

Design direction for the CODM Filter Lab. Read this before changing UI. It describes the site as built, the reason for each decision, and the rules that keep it consistent.

This file is the direction. `antislop-ui` treats `DESIGN.md` as the winner when both `DESIGN.md` and `design.md` exist. `antislop-pixel` can measure a reference (screenshot, live link, or screen recording) and emit a `design.md` with a `:root` token block and measurement tables. Use that measured file as evidence to update this one, then confirm the change. Do not rebuild the live component tree from a pixel clone: a reference build replaces the component tree and collides with existing buttons and flows. CODM yellow stays the highlight even if a measured gold appears in the reference.

## What the site is

An unofficial, fan-made tool for Call of Duty: Mobile colour filter share codes. Visitors either copy a ready-made look or build their own, then paste the 22-number code into CODM (Settings, Audio and Graphics, Graphic Style, Import). Most visitors arrive on a phone, often with the game open in another app.

**Design read:** a companion utility for CODM players, in the visual language of the MW4 menus (main menu, Quick Play, settings), keeping CODM yellow as the accent, dial **ENERGY 2 / RHYTHM 2 / MOTION 2**.

- ENERGY 2: confident brand type and one loud accent, but the page is a tool, not a poster.
- RHYTHM 2: a cinematic gallery stage, then a dense working area. Two compositions, not a template of identical sections.
- MOTION 2: a slow push-in on the stage, sheet and panel transitions, smoke behind. No scroll choreography.

## Identity

| Decision | Reason |
|---|---|
| Dark theme only (`ink #080807`, warm charcoal like MW4's menus) | CODM's own menus are dark and the site is used next to the game; a light page would flash between apps. No theme toggle is shipped, so there is no second mode to keep working. |
| CODM yellow `#ffea3b` as the main highlight | Taken from the official wordmark. Locked: primary action on each screen (Copy code, Copy, Done), active tab or chip, focus rings, compare divider. Nothing else is yellow. MW4 gold `#e2b450` is the sheen reference only, never a replacement colour. |
| Olive selection, lime `#a9c75a` for "done" | The selected Shadows / Midtones / Highlights row uses MW4's settings highlight: an olive gradient with a lime edge and light text. Lime also marks completed import steps and the copied state. |
| Hitmarker type family | The Call of Duty brand typeface (Condensed for UI, Text for body, Normal Black for titles), supplied by the owner and self-hosted. Obel Mono (SIL OFL 1.1, chosen by the owner) only for share codes and readouts, so the 22 numbers line up and read as data; self-hosted, subset to ASCII, licence at `public/fonts/ObelMono-OFL.txt`. |
| Cut corners (`.cut`, `.cut-sm`) | The clipped corner of CoD menu panels and buttons. The identity motif, applied to panels, primary buttons and the stage. |
| Metallic sheen on yellow fills | MW4's active blocks (Quick Play, the selected menu item) are metallic. A light-to-dark sheen sits on every `bg-codm` fill; the colour stays CODM yellow (the owner compared it with MW4 gold `#e2b450` and kept the yellow). |
| Frosted glass panels | MW4's mode list and challenge cards are translucent over the scene. The editor panels, look cards and the screen-test panel use `Glass` from `glisse` (`npm install glisse`), Apple's Liquid Glass for the web, with a warm dark tint (`rgb(28 27 22 / 0.55)`) so the surface stays MW4 charcoal rather than Apple grey. `data-theme="dark"` on the root selects glisse's dark tokens. Glass stays on those named panels only, not on chips or buttons. CODM yellow remains the highlight. |
| Scanlines on the stage and tonal scope | A faint HUD texture on the two surfaces that show game imagery, nowhere else. |
| Smoke background (three.js) | Warm sepia billows with a gold glow from the left, like MW4's main menu. Moves slowly behind everything like a menu screen. 24 fps, paused while a pointer is down or the tab is hidden, a third of the resolution on touch screens. |
| Official logo in the header | Used with the owner's approval; the page and the share card both say "Unofficial fan-made". |

## Colour tokens

Defined in `src/app/globals.css` under `@theme`. Core palette: ink, panel, text, CODM yellow, lime. Neutrals do not count against the palette.

| Token | Value | Use |
|---|---|---|
| `ink` | `#080807` | Page background |
| `panel` / `panel-2` | `#14140f` / `#1d1c17` | Raised surfaces, inactive controls |
| `line` | `#34322a` | Borders and dividers (never text) |
| `mute` | `#9a958a` | Secondary text |
| `text` | `#ece8de` | Body text |
| `codm` / `codm-light` | `#ffea3b` / `#fff38a` | Accent, hover of the accent |
| `lime` | `#a9c75a` | Completed state, edge of the selected row |
| `olive` | `#4f5c35` | Selected-row gradient |

The tonal scope adds two functional colours for the Range handles: shadows `#8fc2ff`, highlights `#ffc46b`. They mark which handle is which and appear nowhere else.

**Measured contrast (WCAG AA needs 4.5:1 for body text):** text on ink 16.4:1, mute on ink 6.7:1, mute on panel 6.2:1, mute on panel-2 5.7:1, text on olive 5.9:1, black on CODM yellow 17.1:1. Mute on `line` is 4.3:1, so muted text never sits directly on a `line` fill.

## Type

| Role | Font | Size |
|---|---|---|
| Page title "Filter Lab" | Hitmarker Normal Black, uppercase | 30px phone, 72px from `sm` |
| Section titles, look names | Hitmarker Normal Black, uppercase | 30 to 36px; look names 36 to 96px on the stage, one step smaller for names over 12 characters |
| Controls, labels, buttons | Hitmarker Condensed Bold, uppercase | 14 to 18px |
| Body and descriptions | Hitmarker Text | 14 to 16px |
| Share codes, numeric readouts | Obel Mono, weight 500 | 12 to 14px |

Wide letter spacing is used only for the "Unofficial fan-made tool" marker and small eyebrow labels (tonal range, share code), matching CoD menu labels. Body copy is sentence case.

## Layout and breakpoints

States are set where the content breaks, not by device:

| Width | Header | Gallery | Generator |
|---|---|---|---|
| under 640 | Logo and title on one row, subtitle below | Square stage (a 4:3 one clipped long look names at 360 px), filmstrip and game chips scroll sideways; screen-test panel below, one short row | Stacked; only the preview canvas is pinned (22% of the viewport). Exposure, samples and zone tabs scroll with the controls |
| 640 to 767 | Stacked, large title | 21:9 stage | Stacked; canvas pinned at 27% of the viewport |
| 768 to 1279 | Stacked | 21:9 stage | Stacked, pinned preview grows to 38% of the viewport |
| 1280 and up | Stacked | 21:9 stage | Zone list, preview and controls in three columns; preview not pinned |

- The share-code bar sits at the top of the editor. A short bar with the code and Copy docks to the bottom only while the editor fills most of the screen and its own bar is scrolled away, so the gallery's first screen stays clear; the page reserves the dock's height with bottom padding.
- The preview frame shrinks to the picture's width below `xl`, so it is never pillarboxed.
- No horizontal overflow at 390, 768, 1024 or 1440 (checked).
- Every touch target is at least 44 by 44px: range inputs are 44px tall with a 6px visible track, number fields grow to 44px on coarse pointers, and the Simple/Advanced switch has a 72 by 44px hit area around its smaller visual.

## Components

- **Look stage and filmstrip.** One look fills the stage with a slow push-in; the filmstrip below switches looks (click or arrow keys) and auto-plays every 7 s until the visitor picks one, hovers or copies. Reduced motion turns off autoplay and the zoom.
- **Screen test.** A panel below the gallery takes one screenshot (drop, file picker, or paste anywhere on the page; a portrait shot is centre-cropped to a landscape frame). From then on the stage, the filmstrip and the generator preview are graded on the visitor's own frame, labelled "Your screen · approx.", and a Compare button on the stage, held down, shows the ungraded frame (holding it stops autoplay). Its button is secondary so Copy stays the one yellow action; when it is on, it says that saved look cards will show the screenshot, which can contain names. The screenshot is a fallback preview source: an image uploaded in the preview itself wins, and "Sample scene" returns to the screen test, then "Remove screen test" to the sample. Nothing leaves the browser.
- **Stage label.** Says what the picture is: "In game" when it is a CODM capture with that exact code applied (the creator-shared looks), "Inspiration" when it is a reference the look was built from, "Preview" when the look is graded onto a built-in scene, and "Your screen · approx." during a screen test.
- **Game chips.** Filter the looks by the game they come from (MW4, Black Ops 7, MWII, Vanguard, MW 2019, Cold War). Games are facts checked against sources, unlike mood labels.
- **Generator.** Simple/Advanced switch, Undo and Redo, a zone list (Shadows, Midtones, Highlights), and controls that mirror the in-game Customize Color screen: 8 hue swatches plus a 0 to 100 slider, Tint, Saturation, Brightness. Parity with the game matters more than a novel control, because players reproduce or tweak these values in CODM.
- **Tone map (the in-game Range bar).** Directly under the preview in Advanced mode: a luminance histogram of what the preview shows, with the two Range handles on top. It replaces the old Range panel and its two sliders, so the split between zones is always in view while any zone is edited. Draggable and keyboard operable (arrows, Shift for bigger steps, Home, End); each handle writes edge = handle + 100, as the game does. Hidden in Simple mode, where the range does not apply. On phones it scrolls with the controls, so the pinned viewfinder stays the same height.
- **Preview.** The look applied to a real CODM frame or to the visitor's own screenshot, graded on the GPU. Six built-in scenes are CODM screenshots the owner captured on the default filter, picked so each has deep shade, sky and saturated colour: Shipment 2019 (Modern Warfare 2019), Combine (Black Ops III), Hijacked (Black Ops II), Armada Strike (Black Ops Cold War), Crossfire (Call of Duty 4) and Firing Range (Black Ops), map names checked against Activision and press coverage. A row of 44px buttons switches between them (lime marks the chosen one). The row hides while an upload or the screen test supplies the frame. Drag sideways across it (or use the Compare slider) to see the original; the drag only starts after a deliberate sideways pull so vertical scrolling still works on phones. Double-click resets the split. Below Compare, one muted mono line says which exposure the grade uses: "Auto-exposure: 1.46 (from screenshot)", or "Auto-exposure: 1.40 (typical; screenshot is compressed)" for a JPEG, WebP or recompressed image, or "(typical; sample scene is compressed)" on the built-in scenes. In the game exposure is automatic, set by the map and its light, so it is never shown as a control a player could set: the grade runs on light before exposure, the screenshot is read for it, and it is not part of the share code. The line opens an "Adjust" disclosure with a slider labelled "Screenshot brightness (preview only — not a game setting)" (0.5 to 2, step 0.01; double-click or "Back to auto" returns to the estimate) and one help sentence saying the game sets exposure automatically from the map's light. A manual value lasts until the frame changes.
- **Undo and redo.** Share codes are the steps. A drag settles into one step after 400 ms; loading a look or a pasted code is a step; the code a shared link opens with is the starting point, not a step. Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z and Ctrl+Y, except while typing in a field. Up to 50 steps, kept for the visit only.
- **Code bar.** At the top of the editor: the code, Copy, Save, and the paste field with Load and Reset. Copy says "Copied" only when the clipboard took the code and "Blocked" when the browser refused. The paste field finds a code inside surrounding text (a look name, a share link, numbers separated by spaces), then the strict codec decides whether it is valid. A shared link (`#c=`) opens the page scrolled to it.
- **Docked code bar.** Code and Copy only, sliding up from the bottom edge while the editor is in view and the code bar is not. Hidden (and inert) everywhere else.
- **Pin to compare.** "Pin this grade" under the preview keeps the current grade; the compare wipe then shows it on the left ("Pinned · name") and the grade being edited on the right ("Editing"), opening halfway. Swap, Copy compare link (`#c=<code>&p=<pinned>`) and Unpin sit in the same row. "Needs tweaking" in the import guide pins the copied code and opens the editor on it. Pinning is a view, not an undo step.
- **Your codes.** Below the editor, shown once there is something in it: Saved (up to 30, renameable) and Recently copied (the last 8, written on copy only). Each row has Load, Copy and Remove; the row of the code in the editor is marked in lime. Stored in this browser only, and the page says so.
- **Cranked switch.** Looks measured from footage carry a second, stronger code (twice the difference from typical footage), named after the Call of Duty mode. A square switch like Simple / Advanced, labelled Cranked, sits under the look's note on the gallery stage and on its look page; when on, the stage art, Copy, Customize, the shown code and the values use the Cranked code and the name reads "(Cranked)". On the stage it stays on as the visitor moves between looks (looks without one show their own code), and turning it stops autoplay. It is a `role="switch"` so its state is announced.
- **Look pages.** `/look/<slug>` for every look but Default: the picture with its label, mode and game, the note, Copy and Customize, the code with a clipboard icon beside it (copies in one tap without opening the import guide) and the in-game import path, the values as the game's Customize Color screens round them (and the Range handles, which the game shows without numbers), and more looks from the same game. The gallery stage links to it ("Look page"), beside the Cranked switch where a look has one. A look without a still is previewed on a CODM scene and shares the site's link card.
- **Zone tabs.** Below `xl`, Shadows / Midtones / Highlights sit in the pinned preview, under the image.
- **Import guide.** Opens after any copy and stays until Done or Esc: the seven in-game steps as a checklist, the code with Copy again, a QR that opens the generator with the code on a phone (shown from `sm` up, since a phone visitor is already on their phone), Save look card, and Needs tweaking. A collapsed "Watch it done" clip (muted, looping, loads only when opened) shows the import on the MP tab. "Skip the steps next time" switches to a short toast.
- **Look card.** A 1200 by 630 PNG with the look's image (or the visitor's graded screenshot during a screen test), name, code and a QR back to the site, always marked "Fan-made filter lab". Shared through the system share sheet when the browser has one, downloaded otherwise.

## Motion

- Stage: opacity cross-fade and a push-in lasting the 7 s dwell.
- Sheets and the import guide: spring slide.
- Every motion is optional: `prefers-reduced-motion` removes the push-in, autoplay and transitions.
- Nothing else animates on scroll.

## Accessibility

- Visible yellow focus ring on everything (`:focus-visible`), never removed without a replacement.
- Pointer cursor on every enabled control (set in the base layer, since Tailwind v4 resets buttons to the default cursor); `not-allowed` when disabled.
- Custom controls use the right roles: the filmstrip is a `tablist`, the mode control is a `switch`, the scope handles are focusable `role="slider"` elements with values and labels.
- The import guide is a non-modal dialog: it takes focus when it opens, closes with Esc, and hands focus back to the control that opened it. When the copy was blocked its heading says so.
- Nothing that changes on its own is a live region. The autoplaying stage and the code readout are silent; a look the visitor picks is announced once, and copy results go to a status message. Focus inside the stage pauses autoplay. The filmstrip takes arrow keys, Home and End.

## Measuring a change with antislop-pixel

When a reference is supplied (a screenshot, a live link, or a recording) and the owner agrees to measure it:

1. Run `antislop-pixel` for Output B only (`design.md`). Do not also emit a Reference Website in the same pass.
2. Keep debug artefacts in `.antislop-pixel/`. The measured file is evidence, not a second direction.
3. Review the `:root` tokens and the tables. Carry over only what matches this file's identity. CODM yellow `#ffea3b` remains the highlight. A measured gold or a different accent is a deviation, not a replacement.
4. Confirm the updated tokens with the owner, then write them here. This file stays the one agents read before changing UI.

## Content rules

- No decorative indicator dots or status lights: a mark must mean a state the visitor can change. No tooltip or hint that restates its control's label, and no taglines; a hint earns its place only by saying something the control cannot.
- No numbers, testimonials or claims without a source. Footage-based looks say what they were derived from and that the result is subtle and should be tested in game.
- Game and map attributions are checked against published sources.
- Card images from gameplay videos are cropped so no other player's gamer tag is visible.
- "Unofficial fan-made tool" appears in the header, the footer disclaimer and on every look card.

## Performance

- Grading runs in a WebGL fragment shader that matches the CPU version within 1/255. On first use it grades a grey pixel and reads it back; a driver that draws nothing falls back to the CPU path.
- three.js (smoke background only), the QR encoder and the card renderer load with `import()`, off the critical path. The preview scenes are 41 to 51 KB WebP stills loaded one at a time, which replaced a three.js scene (about 185 KB gzipped plus a render on the phone).
- The CPU grade (fallback preview, thumbnails, screen test, cards) builds its per-zone constants once per grade and skips zones that change nothing; `src/lib/grade.test.ts` keeps the original loop as an oracle and asserts identical pixels.
- Screen-test grades run one per task, are cached per size (28 entries: a thumb and a stage frame for every look), and a replaced screenshot's cached pixels are freed.
- Uploads are scaled so the long side is at most 1280px, which keeps a portrait phone screenshot under a 2048px GPU texture limit.
- A link preview image (`public/og.jpg`, 85 KB, brand fonts, marked fan-made) is fetched only by chat and social unfurlers.
- The filmstrip uses 352px thumbnails, lazy-loaded.
- Backdrop blur only on the two elements that sit over scrolling content: the fixed code bar and the pinned phone viewfinder.

## What was merged from the arena remakes, and what was not

Round 2 (nine remakes, judged with fresh-context reviewers) is written up in [docs/ARENA-MERGE-2.md](docs/ARENA-MERGE-2.md), and what followed in [docs/AFTER-MERGE.md](docs/AFTER-MERGE.md). It added the screen test, undo/redo, the link preview card, honest copy results, the screen-reader fixes and a faster CPU grade, and dropped the Blend Atlas, Vibe Finder, Duel, the wall of looks, the live-frame rewrite and both service workers. The tables below are round 1.

Eight remakes branched from the same commit. Ideas that several of them reached independently were weighted more.

| Picked | From | Why |
|---|---|---|
| QR hand-off to a phone and the look card | d55d3f96 (cards also in 947ec79d and 2cad37b9) | The code has to end up on a phone; on desktop that hop was missing. Code-split, so it costs nothing until used. |
| Tone map in place of the Range sliders, under the preview | d55d3f96 and ed32f292 | Makes the least understood control visible, and keeps it in view while editing any zone. The owner asked for it to replace the Range bar sliders. |
| Drag across the preview to compare, after a deliberate pull | ed32f292, d55d3f96, 2cad37b9 | Three remakes converged on it; the pull threshold keeps phone scrolling intact. |
| GPU self-test before trusting the shader | ed32f292 | Cheap guard against a preview that silently never grades. |
| Filter chips for the looks | 49aa1fc3 and 2cad37b9 (as moods) | Twelve looks need a filter; game names replace subjective mood tags. |
| One-row header on phones | 49aa1fc3 | Saves about a third of the first phone screen. |

| Dropped | From | Why |
|---|---|---|
| Fake tactical HUD chrome: clock, "SYS ONLINE", "STATUS: ACTIVE", "V2.0" | 321859aa | Decorative text that claims a system state that does not exist. |
| Cyber HUD and "audio-reactive" UI | 63bf5f71 | Does not build (unclosed brace in `scene.ts`); decoration without a job. |
| Page-wide ambient tint from the active filter | 2431d576 | Clever, but recolours the accent and text with every grade, which puts contrast at the mercy of the look; adds constant GPU work. |
| Colour wheels for hue and tint | d55d3f96, 2cad37b9 | Hide the 8-swatch plus slider structure players see in game. |
| Fifteen-feature console: telemetry HUD, macros, blend lab, loadouts, shortcuts overlay | 2cad37b9 | Feature count over clarity; most panels restate the same settings. |
| "Find your visual edge" marketing hero | 49aa1fc3 | Marketing copy for a free tool; the header already says what the site does. |
| All looks shown graded on one 3D frame instead of their images | 947ec79d, ed32f292 | Honest comparison, but the stills were chosen by the owner and the subtle footage-based looks all look alike on the sample scene. (Round 2's screen test does this on the visitor's own screenshot instead, which is where the comparison is meaningful.) |
| Editor as a full-screen mode and a single "bench" page | 947ec79d, ed32f292 | Large restructures of a layout that was just tuned for phones (pinned viewfinder); the gain did not justify the churn. |
| Hash-restore fix under React StrictMode | 2431d576 | Only affects development builds; production runs effects once. |
