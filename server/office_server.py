"""Office scan server: serves the app on the local network and finds product boxes with Grounding DINO on this PC.
Photos are processed in memory only: never saved, never sent to the internet."""
import hmac, io, ipaddress, json, os, secrets, socket, sys, threading, time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
import torch
from PIL import Image, ImageOps
from torchvision.ops import nms
from transformers import AutoModelForZeroShotObjectDetection, AutoProcessor

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8780
MODEL = "IDEA-Research/grounding-dino-tiny"
THRESHOLD = 0.33  # chosen on only three photos; re-check as more real photos are tried
LOCK = threading.Lock()
WAITING = threading.BoundedSemaphore(4)  # more scans than this at once are turned away
# The PIN lives outside the app folder, so it is never served or committed to the public repository.
PIN_FILE = os.path.join(os.path.dirname(APP), "office-pin.txt")
if not os.path.exists(PIN_FILE):
    with open(PIN_FILE, "w") as f:
        f.write(f"{secrets.randbelow(1_000_000):06d}")
with open(PIN_FILE) as f:
    PIN = f.read().strip()
if len(PIN) < 6:
    sys.exit(f"PIN kam se kam 6 ank ka hona chahiye: {PIN_FILE}")
MAX_WRONG, WINDOW = 10, 600  # 10 wrong PINs in 10 minutes pauses PIN checking
wrong, wrong_lock = [], threading.Lock()


def check_pin(given):
    """200 = correct, 401 = missing or wrong, 429 = too many wrong tries."""
    with wrong_lock:
        now = time.time()
        wrong[:] = [t for t in wrong if now - t < WINDOW]
        if len(wrong) >= MAX_WRONG:
            return 429
        if given and hmac.compare_digest(given.encode(), PIN.encode()):
            return 200
        if given:
            wrong.append(now)
        return 401

SERVED = {".", "index.html", "manifest.json", "service-worker.js", "THIRD_PARTY_LICENSES.md", "css", "js", "assets", "vendor", "models", "templates"}

print("Model load ho raha hai...", flush=True)
processor = AutoProcessor.from_pretrained(MODEL)
model = AutoModelForZeroShotObjectDetection.from_pretrained(MODEL).eval()


def detect(jpeg):
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(jpeg))).convert("RGB")
    inputs = processor(images=img, text="a product box.", return_tensors="pt")
    with LOCK, torch.no_grad():
        out = model(**inputs)
    res = processor.post_process_grounded_object_detection(out, inputs.input_ids, threshold=THRESHOLD, text_threshold=0.2, target_sizes=[img.size[::-1]])[0]
    boxes, scores = res["boxes"], res["scores"]
    keep = nms(boxes, scores, 0.45)
    found = [(b, s) for b, s in zip(boxes[keep].tolist(), scores[keep].tolist())]

    def inside(a, b):  # share of box a that lies in box b
        w, h = min(a[2], b[2]) - max(a[0], b[0]), min(a[3], b[3]) - max(a[1], b[1])
        return max(w, 0) * max(h, 0) / max((a[2] - a[0]) * (a[3] - a[1]), 1)

    # a rectangle that holds two or more other boxes is the whole group, not one box
    found = [(b, s) for b, s in found if sum(inside(o, b) > 0.8 for o, _ in found if o is not b) < 2]
    W, H = img.size
    return {"boxes": [{"x": max(b[0], 0) / W, "y": max(b[1], 0) / H, "w": (min(b[2], W) - max(b[0], 0)) / W,
                       "h": (min(b[3], H) - max(b[1], 0)) / H, "conf": round(s, 3)} for b, s in found]}


class Handler(SimpleHTTPRequestHandler):
    timeout = 60

    def __init__(self, *a, **k):
        super().__init__(*a, directory=APP, **k)

    def allowed(self):
        if ipaddress.ip_address(self.client_address[0]).is_private:
            return True
        self.send_error(403)
        return False

    def reply(self, data, code=200):
        body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_head(self):  # serve the app files only: no hidden files, no folder listings, nothing else
        path = self.translate_path(self.path)
        parts = os.path.relpath(path, APP).split(os.sep)
        if any(p.startswith(".") and p != "." for p in parts) or parts[0] not in SERVED:
            self.send_error(404)
            return None
        return super().send_head()

    def list_directory(self, path):
        self.send_error(404)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_GET(self):
        if not self.allowed():
            return
        if self.path.split("?")[0] == "/detect/status":
            return self.reply({"engine": "office"})
        super().do_GET()

    def do_POST(self):
        if not self.allowed():
            return
        size = int(self.headers.get("Content-Length") or 0)
        # image/jpeg forces a CORS preflight, which is never granted: other websites cannot call this
        if self.path != "/detect" or self.headers.get("Content-Type") != "image/jpeg" or not 0 < size <= 15_000_000:
            return self.reply({"error": "bad request"}, 400)
        body = self.rfile.read(size)
        code = check_pin(self.headers.get("X-Pin", ""))
        if code != 200:
            return self.reply({"error": "PIN galat hai" if code == 401 else "Bahut baar galat PIN. 10 minute baad try karein"}, code)
        if not WAITING.acquire(blocking=False):
            return self.reply({"error": "Computer busy hai, thodi der baad try karein"}, 503)
        try:
            self.reply(detect(body))
        except Exception as e:
            print("scan error:", e, flush=True)
            self.reply({"error": "Photo scan nahi ho payi"}, 500)
        finally:
            WAITING.release()


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # no data is sent; only picks the local interface
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


ThreadingHTTPServer.allow_reuse_address = False  # on Windows reuse would let two servers share the port
server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
print(f"\nTAIYAR. Phone (same Wi-Fi) par kholein:  http://{lan_ip()}:{PORT}\nScan PIN: {PIN}   (file: office-pin.txt)  Is window ko band mat karein.\n", flush=True)
server.serve_forever()
