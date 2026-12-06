# Training a RAJ GROUP box detector (not done yet — needs your photos)

The browser app can only count boxes *reliably* with a model trained on **your** packaging. A generic COCO model does not know your
cartons, and the built-in classical detector is only a fallback. **No custom model has been trained in this repository.**

## 1. What photos to collect (minimum 300, ideally 800+)
* Every product/packaging family you stock, in **piles of 1, 5, 10, 25, 50+** boxes.
* Arrangements: rows, columns, grids, stacked 2-5 high, leaning, mixed sizes, tight (touching) and loose.
* Angles: straight-on, 20-45° from the side, from above; two distances (whole pile / half pile).
* Lighting: warehouse tube light, daylight at a door, dim aisle, flash on/off, shiny tape glare.
* Backgrounds: rack, floor, pallet, table.
* Hard cases on purpose: partly hidden boxes, boxes at the image edge, similar-looking neighbours.
* Phone: the same phones your staff use, full-resolution JPEG (do not downscale).
* Separately, 100+ **close-ups of labels** (part number + MRP sticker) for OCR tuning.

## 2. Annotation
Use Label Studio, CVAT or Roboflow. One class: `box`. Draw a tight rectangle around **each physical carton's visible face**
(not around stickers/logos). Annotate partially hidden boxes only if >~50 % of the carton is visible (be consistent).

## 3. Split without leakage
Split by **pile/session, not by photo**: all photos of the same pile (different angles) must go into the same split.
Suggested 70 / 15 / 15 train / val / test. Keep the test set untouched until the end. `train_yolo.py` expects
`dataset/images/{train,val,test}` + `dataset/labels/{train,val,test}` (YOLO txt format) and `dataset/data.yaml`.

## 4. Train (Google Colab or any GPU PC)
```
pip install ultralytics onnx onnxruntime
python training/train_yolo.py --data dataset/data.yaml --epochs 100
```
**Licence warning:** Ultralytics YOLO is AGPL-3.0 (commercial licence otherwise). For a closed internal business tool get legal
advice, or train with an Apache/MIT detector (e.g. YOLOX, RT-DETR implementations) and export ONNX with the same output layout.
The browser code accepts YOLOv8-style `[1, 4+nc, N]` and end-to-end `[1, N, 6]` outputs.

## 5. Evaluate *counting*, not just mAP
`train_yolo.py` prints per-image **exact-count rate, mean absolute count error, misses and duplicates** on the test split.
Do not deploy until exact-count rate on the test set meets what you need (e.g. >= 95 % on piles up to 25).

## 6. Deploy
Copy `best.onnx` -> `models/box-detector.onnx`, copy `models/model-config.example.json` -> `models/model-config.json`, bump
`VERSION` in `service-worker.js`, commit, push. Open Settings in the app: it should report "Trained model loaded".
