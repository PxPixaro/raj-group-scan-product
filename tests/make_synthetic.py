"""Generates the synthetic carton photos used in tests/TEST_REPORT.md (requires Pillow). Run from tests/."""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import random
random.seed(3)
def mk(path, rows, cols, specs, W=1800, H=1300):
    im = Image.new('RGB', (W, H), (150, 120, 85)); d = ImageDraw.Draw(im)
    for _ in range(4000):
        x, y = random.randrange(W), random.randrange(H); d.point((x, y), fill=(140+random.randrange(25), 110+random.randrange(25), 75+random.randrange(25)))
    f = ImageFont.truetype('arialbd.ttf', 44); f2 = ImageFont.truetype('arial.ttf', 30)
    bw, bh = W//(cols+1)-10, H//(rows+1)-14; gx = (W-cols*(bw+20))//2; gy = (H-rows*(bh+20))//2; i = 0
    for r in range(rows):
        for c in range(cols):
            if i >= len(specs): break
            part, mrp = specs[i]; i += 1; x = gx+c*(bw+20); y = gy+r*(bh+20)
            d.rectangle([x+6, y+6, x+bw+6, y+bh+6], fill=(70, 55, 40)); d.rectangle([x, y, x+bw, y+bh], fill=(236, 232, 222), outline=(40, 40, 40), width=3)
            d.rectangle([x, y, x+bw, y+bh//4], fill=(10, 79, 168)); d.text((x+12, y+6), 'RAJ AUTO', font=f2, fill='white')
            d.text((x+14, y+bh//4+12), 'PART NO', font=f2, fill=(60, 60, 60)); d.text((x+14, y+bh//4+44), part, font=f, fill=(0, 0, 0))
            if mrp:
                d.rectangle([x+10, y+bh-70, x+bw-10, y+bh-14], fill=(255, 235, 80), outline=(0, 0, 0)); d.text((x+18, y+bh-62), f'MRP Rs. {mrp:,}.00', font=f2, fill=(0, 0, 0))
    im.filter(ImageFilter.GaussianBlur(0.8)).save(path, quality=92)
mk('synth_25_m555.jpg', 5, 5, [('M-555', 2530)]*15+[('M-555', 2680)]*10)
mk('synth_25_3unread.jpg', 5, 5, [('M-555', 2530)]*12+[('M-555', 2680)]*10+[('M-555', None)]*3)
mk('synth_multi.jpg', 2, 3, [('M-555', 2530)]*2+[('M-556', 1500)]*2+[('M-1001', 999)]*2)
mk('synth_5.jpg', 1, 5, [('M-555', 2530)]*5)
Image.open('synth_25_m555.jpg').filter(ImageFilter.GaussianBlur(14)).save('synth_blurred.jpg')
