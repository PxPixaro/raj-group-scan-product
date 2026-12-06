"""Train + evaluate a single-class box detector and export ONNX for the browser app.
usage: python training/train_yolo.py --data dataset/data.yaml --epochs 100
"""
import argparse, glob, os
from ultralytics import YOLO  # AGPL-3.0 - see training/README.md

ap = argparse.ArgumentParser()
ap.add_argument('--data', required=True); ap.add_argument('--epochs', type=int, default=100)
ap.add_argument('--model', default='yolov8n.pt'); ap.add_argument('--imgsz', type=int, default=640)
a = ap.parse_args()

m = YOLO(a.model)
m.train(data=a.data, epochs=a.epochs, imgsz=a.imgsz, patience=30, degrees=8, perspective=0.0005, mosaic=1.0, hsv_v=0.4)
best = YOLO(os.path.join(m.trainer.save_dir, 'weights', 'best.pt'))

# ---- counting accuracy on the held-out test split ----
import yaml
cfg = yaml.safe_load(open(a.data)); root = cfg.get('path', os.path.dirname(a.data))
imgs = sorted(glob.glob(os.path.join(root, cfg['test'], '*.*')))
exact = err = miss = dup = 0
for p in imgs:
    gt_file = p.replace('images', 'labels').rsplit('.', 1)[0] + '.txt'
    gt = len(open(gt_file).read().strip().splitlines()) if os.path.exists(gt_file) else 0
    pred = len(best.predict(p, imgsz=a.imgsz, conf=0.4, iou=0.5, verbose=False)[0].boxes)
    exact += pred == gt; err += abs(pred - gt); miss += max(0, gt - pred); dup += max(0, pred - gt)
n = max(1, len(imgs))
print(f'TEST images={len(imgs)} exact-count={exact/n:.1%} MAE={err/n:.2f} missed={miss} extra/duplicate={dup}')

best.export(format='onnx', imgsz=a.imgsz, opset=12, simplify=True)
print('Copy the exported best.onnx to models/box-detector.onnx')
