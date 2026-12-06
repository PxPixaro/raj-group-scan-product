# Detection model slot

Drop a trained YOLO model here to switch the app from the *experimental* detector to your trained model:

1. `models/box-detector.onnx`  – exported single-class (`box`) detector, 640x640 input
2. `models/model-config.json`  – copy `model-config.example.json` and edit

No model is shipped: **none has been trained yet** (see `../training/README.md`). Until `model-config.json` exists the app uses the
built-in experimental detector and flags every box for verification.
