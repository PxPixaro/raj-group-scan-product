# RAJ GROUP SCAN PRODUCT — AI inventory counting (GitHub Pages web app)

Mobile-first PWA: photograph a pile of product boxes → boxes are detected and numbered → part number and MRP are read **per box**
(OCR) → grouped by part + MRP → mapped to RAJ GROUP codes from your Product Master → verified by an employee → exported to Excel.
Everything runs in the browser; **photos never leave the device**; no backend, no paid API, no analytics.

## Honest status
| Area | Status |
|---|---|
| Camera (rear, high-res still via ImageCapture, stability/blur check, auto-capture, torch, zoom, upload) | Implemented. **Not yet exercised on a real phone** |
| Box detection | Two engines. (a) **Trained YOLO model via ONNX Runtime Web** — fully wired, **no model trained yet** (needs your photos, see `training/`). (b) **Built-in classical detector** (edge/region segmentation) — works on clean, separated boxes in tests, *experimental*, every box is flagged orange for verification. Do not rely on it for stock-taking until validated |
| Mark each box (default without a trained model) | Drag a rectangle or tap on every box; the count is the number of marks. Scans where every box was dragged are kept on the device as YOLO training data (Settings → Download ZIP) |
| OCR | Tesseract.js (vendored, offline-capable). Per-box crop; multi-pass (raw → contrast → binarised → rotated). Works on synthetic labels; real-sticker accuracy unmeasured |
| MRP per box, grouping, "MRP NOT DETECTED" | Implemented, unit-tested |
| Product Master (import xlsx/csv, CRUD, conflicts, export, template) | Implemented |
| Sessions, history, undo, duplicate-photo warning, backup/restore | Implemented (IndexedDB) |
| Excel/CSV export | Implemented (ExcelJS; formula-injection safe; numeric qty/MRP; text codes) |
| PWA / offline | Service worker written; **not verified in a real browser** (see `tests/TEST_REPORT.md`). Offline works only after the OCR engine (and model, if any) were loaded once online — use Settings → *Prepare offline use* |
| Languages | English; `LANG` table in `js/app.js` is ready for Hindi/Gujarati |

The app never shows an AI result as verified: boxes are green only when detection confidence, part-number OCR (matching the Product
Master) and MRP confidence all pass, or after an employee saves/marks them verified. Manual edits, removals and quantity adjustments
(with a mandatory reason) are recorded and appear on the Excel *Audit* sheet.

## Architecture
```
index.html            UI shell (all views)            js/core.js      pure logic: parsing, matching, grouping, CSV (node-tested)
css/app.css           brand theme from the logo        js/detector.js  ONNX YOLO engine + classical fallback
js/app.js             controller/state/UI              js/ocr.js       Tesseract per-box OCR + preprocessing
js/camera.js          camera, quality, photo hash      js/exporter.js  xlsx/csv        js/db.js IndexedDB
vendor/               Tesseract, ExcelJS, ORT (no CDN) models/        put trained model here (replaceable, no code change)
training/             data-collection guide + train/eval script      tests/  unit tests, synthetic images, report
```
Detection is behind `RGDetector.detect(canvas)` → `[{x,y,w,h,conf}]`; replacing the model needs no UI changes.
Brand colours were sampled from the logo: blue `#0a4fa8 / #0a78e6`, gold `#f5b800`, amber `#f08a00`.

## Deploy on GitHub Pages
1. Create a repo, push the **contents of this folder** (`index.html` at repo root; `.nojekyll` included). `vendor/` is ~30 MB, each file < 100 MB.
2. Settings → Pages → Deploy from branch `main` / root. Open `https://<user>.github.io/<repo>/` (HTTPS = camera allowed).
3. Paths are all relative, so sub-path hosting works. After changing files bump `VERSION` in `service-worker.js`.
4. Phone: open the URL → *Add to Home Screen*. First use needs internet (loads OCR engine, ~15 MB), then Settings → *Prepare offline use*.

Local test: `python -m http.server 8000` then open `http://localhost:8000` (camera works on localhost).

## Using it
Home → **SCAN BOXES** (count only) or **SCAN BOXES + MRP** (or the matching Upload buttons) → review numbered boxes (tap a box to edit part/MRP, remove it, re-read; *Add missed box* to
draw one; *Same product for all boxes* for explicit single-product batches) → Result → **Confirm Scan** → session → **Export**.
Import your Product Master first (columns: Company Part Number, Raj Group Product Code, Product Name, Reference MRP; template in `templates/`).
Reference MRP never overwrites a MRP read from a box.

## Tips for accuracy
Hold 40–80 cm away, square-on, good light, no glare; one photo per pile; if a wide shot cannot read labels the app says so — take closer
photos of fewer boxes. Counting needs the trained model for dependable results on stacks and touching boxes.

## Known limitations
* Hidden boxes are never counted (use the recorded ± adjustment with a reason).
* Experimental detector can merge/split touching boxes or miss low-contrast boxes; stacked piles need the trained model.
* Tesseract struggles with tiny, curved, glossy or low-contrast stickers and ₹ symbols; confusable characters are only *suggested*, never auto-replaced.
* Data lives in this browser only (IndexedDB). Clearing site data deletes it — use Settings → Backup.
* No multi-frame video counting: a single high-resolution still is analysed, so duplicate counting across frames cannot occur.
* iPhone Safari: camera and upload work in principle; flashlight/zoom/ImageCapture are not available there.

Licences: `THIRD_PARTY_LICENSES.md`. Tests: `node --test tests/` and `tests/TEST_REPORT.md`.

## Live scan and stacked boxes
- The yellow camera button runs a **live scan** (about 6 seconds): the 3 sharpest frames are counted and the middle count is used; you are warned when frames disagree.
- A camera cannot see boxes that are behind other boxes. On the result screen enter **how many deep** the stack is; the total becomes front count × depth and is recorded as a user entry. Use ± for a partly filled back line.
- For MRP scans, place every box with its MRP side facing the camera.

## Office computer AI (automatic counting)
Run `server/START-OFFICE-SCAN.bat` on the office PC (needs the Python environment in `../yolo-test` with torch, transformers and the cached `IDEA-Research/grounding-dino-tiny` model, Apache-2.0). Open the printed address on a phone on the same Wi-Fi. Photos go only to that PC and are not saved there. Scanning needs the PIN shown in the server window (kept in `../office-pin.txt`, outside this repository); 10 wrong tries pause it for 10 minutes. `tailscale funnel --bg 8780` makes the link public, `tailscale funnel --https=443 off` stops it. Tested on three photos only: not an accuracy figure.
