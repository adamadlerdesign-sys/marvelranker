"""Makes the ready-to-join picture pieces for shared links, one file per title in share/previews/.

  python3 tools/make-previews.py POSTERS [number ...]

POSTERS is a folder with one poster per title, named by its number in CATALOG (0.jpg, 1.png, ...), about 510 x 765
or larger. Give numbers to make only those, for example after adding a title. Needs Pillow, fonttools and brotli.

How it works: the preview is one JPEG of 75 x 40 blocks with a restart marker after every block, so blocks from
different pictures can stand side by side without being decoded. Each title is drawn in each of the three places,
and only the blocks of its own place are kept. The service then joins three pieces and is done.
Change DESIGN whenever the look, the size or the quality changes, and DESIGN in share/_worker.js with it."""
import base64, io, json, os, re, struct, sys
from PIL import Image, ImageDraw, ImageFont

DESIGN = 1
W, H, ROWS, COLS, B = 1200, 630, 40, 75, 16
RED, GOLD, WHITE, DARK = (213, 32, 42), (255, 200, 61), (255, 255, 255), (125, 10, 18)
LEAN, GAP, SS = 96, 22, 2                         # how far an edge leans over the full height, red gap, supersampling
CUT = [(-400, 474), (496, 834), (856, 1700)]      # left and right edge of each place at half height, first place widest
PLACE = [0, 1, 2]                                 # which rank stands where, left to right
QUALITY = 80
HERE = os.path.dirname(os.path.abspath(__file__)); SITE = os.path.join(HERE, '..')

def edge(x, y): return x + LEAN * (H / 2 - y) / H

def font():
    from fontTools.ttLib import TTFont
    html = open(os.path.join(SITE, 'index.html'), encoding='utf8').read()
    b = re.search(r"font-family:'MR Slant'[^}]*?base64,([^)]+)\)", html).group(1)
    f = TTFont(io.BytesIO(base64.b64decode(b))); f.flavor = None; out = io.BytesIO(); f.save(out); return out.getvalue()

def draw(poster, s, face):
    k = SS; rank = PLACE[s]; a, z = CUT[s]; im = Image.new('RGB', (W * k, H * k), RED)
    left, right = max(0, edge(a, H)), min(W, edge(z, 0)); w = max(right - left, H * 2 / 3); h = w * 1.5
    top = -(h - H) * .42; x = (left + right) / 2 - w / 2
    p = poster.convert('RGB').resize((round(w * k), round(h * k)), Image.LANCZOS)
    m = Image.new('L', im.size, 0); ImageDraw.Draw(m).polygon([(edge(a, 0) * k, 0), (edge(z, 0) * k, 0), (edge(z, H) * k, H * k), (edge(a, H) * k, H * k)], fill=255)
    lay = Image.new('RGB', im.size, RED); lay.paste(p, (round(x * k), round(top * k))); im.paste(lay, (0, 0), m)
    d = ImageDraw.Draw(im); tall, wide, z0 = (178, 128, 168) if rank == 0 else (132, 92, 118); y = H - tall; l = max(-60, a - GAP)
    r = (0 if s == 0 else a) + wide
    pts = [(edge(l, y), y), (edge(r, y), y), (edge(r, H), H), (edge(l, H), H)]; d.polygon([(u * k, v * k) for u, v in pts], fill=RED)
    f = ImageFont.truetype(io.BytesIO(face), z0 * k); t = str(rank + 1)
    cx = ((0 if s == 0 else edge(l, y + tall / 2)) + edge(r, y + tall / 2)) / 2 + (-4 if s else 12); cy = y + tall / 2 - 2
    for off, col in ((z0 * .035, DARK), (0, GOLD if rank == 0 else WHITE)): d.text(((cx + off) * k, (cy + off) * k), t, font=f, fill=col, anchor='mm')
    im = im.resize((W, H), Image.LANCZOS); full = Image.new('RGB', (W, ROWS * B), RED); full.paste(im, (0, 0))
    full.paste(im.crop((0, H - 1, W, H)).resize((W, ROWS * B - H)), (0, H)); return full

def owner(row, col):   # blocks belong to the place they lie in; the red gap is shared out at its middle
    y, x = min(H, row * B + B / 2), col * B + B / 2
    return 0 if x < edge((CUT[0][1] + CUT[1][0]) / 2, y) else 1 if x < edge((CUT[1][1] + CUT[2][0]) / 2, y) else 2

def blocks(im):
    b = io.BytesIO(); im.save(b, 'JPEG', quality=QUALITY, subsampling='4:2:0', optimize=False, restart_marker_blocks=1); b = bytearray(b.getvalue())
    i = b.index(b'\xff\xc0'); assert struct.unpack('>H', b[i + 5:i + 7])[0] == ROWS * B; b[i + 5:i + 7] = struct.pack('>H', H)   # the last 10 lines are never shown
    s = b.index(b'\xff\xda'); s += 2 + struct.unpack('>H', b[s + 2:s + 4])[0]; assert b[-2:] == b'\xff\xd9'
    head, data, out, at = bytes(b[:s]), bytes(b[s:-2]), [], 0
    for m in re.finditer(rb'\xff[\xd0-\xd7]', data): out.append(data[at:m.end()]); at = m.end()
    out.append(data[at:]); assert len(out) == ROWS * COLS; return head, out

def piece(poster, face):
    """MRP, design, length of the JPEG head, the head, then per place: 40 row lengths (2 bytes) and the rows."""
    parts, head = [], None
    for s in range(3):
        head, bl = blocks(draw(poster, s, face)); rows = []
        for r in range(ROWS): rows.append(b''.join(bl[r * COLS + c] for c in range(COLS) if owner(r, c) == s))
        assert max(map(len, rows)) < 65536; parts.append(struct.pack('>40H', *map(len, rows)) + b''.join(rows))
    return b'MRP' + bytes([DESIGN]) + struct.pack('>H3I', len(head), *map(len, parts)) + head + b''.join(parts)

if __name__ == '__main__':
    src, only = sys.argv[1], [int(x) for x in sys.argv[2:]]; face = font(); dst = os.path.join(SITE, 'share', 'previews'); os.makedirs(dst, exist_ok=True)
    files = {int(n.split('.')[0]): n for n in os.listdir(src) if re.fullmatch(r'\d+\.(png|jpg|jpeg|webp)', n)}
    from concurrent.futures import ProcessPoolExecutor
    todo = only or sorted(files)
    with ProcessPoolExecutor() as ex:
        for i, b in zip(todo, ex.map(piece, [Image.open(os.path.join(src, files[i])).copy() for i in todo], [face] * len(todo))): open(os.path.join(dst, f'{i}.bin'), 'wb').write(b)
    html = open(os.path.join(SITE, 'index.html'), encoding='utf8').read(); cat = html[html.index('const CATALOG = ['):]; cat = cat[:cat.index('\n];')]
    titles = [json.loads(t) for t in re.findall(r'^\{"t":("(?:[^"\\]|\\.)*")', cat, re.M)]
    json.dump(titles, open(os.path.join(dst, 'titles.json'), 'w', encoding='utf8'), ensure_ascii=False, indent=0)
    print(len(todo), 'made,', len(titles), 'titles')
