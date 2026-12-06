# Third-party components (vendored in `vendor/`, no CDN)

| Component | Version | Licence | Used for |
|---|---|---|---|
| Tesseract.js (+ tesseract.js-core, Tesseract engine) | 7.x | Apache-2.0 | in-browser OCR |
| Tesseract English traineddata `4.0.0_best_int` (@tesseract.js-data/eng) | 4.0.0 | Apache-2.0 | OCR language data |
| ExcelJS | 4.4.x | MIT | .xlsx export / import |
| ONNX Runtime Web | 1.x | MIT | runs a trained detector model (only loaded if `models/model-config.json` exists) |

Licence texts are in `vendor/`. A trained model you add is **your** artefact: if it is trained with Ultralytics YOLO, AGPL-3.0 terms apply (see `training/README.md`).
