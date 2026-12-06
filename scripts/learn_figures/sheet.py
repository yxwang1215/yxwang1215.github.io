"""Contact sheet of PNGs: sheet.py out.png a.png b.png ... (2 columns, half size)."""
import sys
from PIL import Image
ims = [Image.open(p).convert("RGB") for p in sys.argv[2:]]
W = 900; cols = 2
rows = [ims[i:i + cols] for i in range(0, len(ims), cols)]
hs = [max(int(im.height * W / im.width) for im in r) for r in rows]
sheet = Image.new("RGB", (W * cols, sum(hs)), (200, 200, 200))
y = 0
for r, h in zip(rows, hs):
    for k, im in enumerate(r):
        sheet.paste(im.resize((W, int(im.height * W / im.width))), (k * W, y))
    y += h
sheet = sheet.resize((sheet.width * 2 // 3, sheet.height * 2 // 3))
sheet.save(sys.argv[1])
