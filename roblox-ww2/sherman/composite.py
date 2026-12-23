"""Draws the effects over the clean plates from animate.py.
Run:  python3 composite.py PLATEDIR OUTDIR [frame numbers...]"""
import json, math, os, random, sys, glob
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from multiprocessing import Pool

SRC, DST = sys.argv[1], sys.argv[2]
W, H = 1080, 1920

def fbm(n, seed, base=4, octaves=6, gain=.55):
    r = np.random.default_rng(seed); out = np.zeros((n, n), np.float32); amp = 1; tot = 0
    for o in range(octaves):
        g = base * 2 ** o
        layer = Image.fromarray((r.random((g, g)) * 255).astype(np.uint8)).resize((n, n), Image.BICUBIC)
        out += amp * np.asarray(layer, np.float32) / 255; tot += amp; amp *= gain
    return out / tot

def make_puff(seed):
    """billowy density with self-shadowing from a sun at upper left"""
    n = 256; y, x = (np.mgrid[0:n, 0:n] - n / 2) / (n / 2)
    wx = (fbm(n, seed + 50) - .5) * .55; wy = (fbm(n, seed + 90) - .5) * .55
    r = np.hypot(x + wx, y + wy)
    body = np.clip((.92 - r) / .55, 0, 1)
    d = np.clip(body * (fbm(n, seed, 5) * 2.4 - .55), 0, 1) * np.clip((.97 - np.hypot(x, y)) / .22, 0, 1)
    soft = np.asarray(Image.fromarray((d * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(7)), np.float32) / 255
    lit = soft - np.roll(np.roll(soft, 18, 0), 14, 1)          # denser than the up-light neighbour = lit side
    light = np.clip(.78 + lit * 1.35 + (fbm(n, seed + 7, 10) - .5) * .35 - y * .10, .35, 1.3)
    return (Image.fromarray((d * 255).astype(np.uint8)), Image.fromarray((np.clip(light / 1.3, 0, 1) * 255).astype(np.uint8)))

PUFFS = [make_puff(s) for s in range(10)]
_n = fbm(256, 123, 8); NOISE = np.pad(_n, ((0, 256), (0, 256)), mode="symmetric")   # mirrored, so it wraps without seams

def to_lin(a): return a ** 2.2
COL = {"dust": to_lin(np.array([.66, .55, .39], np.float32)), "smoke": to_lin(np.array([.66, .65, .62], np.float32))}

def make_title():
    """caption burnt into every frame"""
    layer = Image.new("RGBA", (W, H)); shadow = Image.new("RGBA", (W, H))
    for text, y, size in (("Roblox Game WIP", 220, 92), ("discord in desc", 315, 52)):
        try: font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", size)
        except OSError: font = ImageFont.load_default(size)
        ImageDraw.Draw(shadow).text((W // 2 + 3, y + 4), text, font=font, anchor="mm", fill=(0, 0, 0, 190), stroke_width=4, stroke_fill=(0, 0, 0, 190))
        ImageDraw.Draw(layer).text((W // 2, y), text, font=font, anchor="mm", fill=(255, 255, 255, 255), stroke_width=3, stroke_fill=(20, 22, 16, 255))
    return Image.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(4)), layer)
TITLE = make_title()

def render_frame(path):
    name = os.path.basename(path)[1:-5]
    J = json.load(open(path))
    img = to_lin(np.asarray(Image.open(f"{SRC}/p{name}.png").convert("RGB"), np.float32) / 255)
    Z = np.asarray(Image.fromarray(np.load(f"{SRC}/p{name}.npy")).resize((W, H), Image.BILINEAR), np.float32)
    V = np.array(J["view"]); fx = J["lens"] / 36 * W
    glow = np.zeros_like(img)
    def proj(p):
        c = V @ np.array([*p, 1.0]); z = -c[2]
        if z < .3: return None
        return W / 2 + c[0] / z * fx, H / 2 - c[1] / z * fx, z
    def region(cx, cy, w, h):
        x0, y0 = int(cx - w / 2), int(cy - h / 2)
        a, b, c, d = max(x0, 0), max(y0, 0), min(x0 + w, W), min(y0 + h, H)
        if c <= a or d <= b: return None
        return (slice(b, d), slice(a, c)), (slice(b - y0, d - y0), slice(a - x0, c - x0))

    # ---- smoke and dust, far to near, soft-clipped against the scene depth
    far = (np.clip((Z - 22) / 120, 0, .8) * (Z < 900))[..., None]              # aerial haze
    img = img * (1 - far) + to_lin(np.array([.74, .76, .78], np.float32)) * far
    draw = []
    for kind, n, pos, vel, size, alpha, u in J["parts"]:
        q = proj(pos)
        if q: draw.append((q[2], kind, n, pos, vel, size, alpha, u, q))
    for z, kind, n, pos, vel, size, alpha, u, (px, py, _) in sorted(draw, key=lambda t: -t[0]):
        rnd = random.Random(n)
        if kind in ("dust", "smoke"):
            d = int(size * 2.7 / z * fx)
            if d < 3 or d > 1500: continue
            dens, light = PUFFS[n % len(PUFFS)]
            ang = rnd.uniform(0, 360) + u * rnd.uniform(-50, 50)
            A = np.asarray(dens.resize((d, d), Image.BILINEAR).rotate(ang, Image.BILINEAR), np.float32) / 255
            Lt = np.asarray(light.resize((d, d), Image.BILINEAR), np.float32) / 255 * 1.3    # light stays sun-aligned
            r = region(px, py, d, d)
            if not r: continue
            s, t = r
            fade = alpha * min(u * 14 + .25, 1) * (1 - u) ** 1.1
            a = np.clip(A[t] * fade * (.95 if kind == "dust" else 1.1), 0, .96) * np.clip((Z[s] - z) / (size * .9) + .55, 0, 1)
            col = COL[kind] * to_lin(Lt[t] * (1.04 if kind == "smoke" else 1))[..., None] ** .8
            if kind == "smoke" and size > .2 and u < .14:                       # fresh smoke is lit by the fireball
                col = col + np.array([1.0, .36, .06]) * (1 - u / .14) * 1.3 * np.clip(Lt[t], 0, 1)[..., None]
            img[s] = img[s] * (1 - a[..., None]) + col * a[..., None]
        elif kind in ("clod", "brass"):
            q2 = proj(np.array(pos) - np.array(vel) * (1 / 60))                     # 180 degree shutter streak
            if not q2: continue
            rad = max((.020 + .020 * rnd.random() if kind == "clod" else .022) / z * fx, .8)
            col = to_lin(np.array([.24, .17, .10] if kind == "clod" else [.85, .62, .22]))
            stroke(img, Z, (q2[0], q2[1]), (px, py), rad, col, z, add=False)

    # ---- emissive: fireball, muzzle flash, side blasts, sparks, tracers
    for kind, n, pos, vel, size, alpha, u in J["parts"]:
        if kind != "fire": continue
        q = proj(pos)
        if not q: continue
        d = int(size * 2.6 / q[2] * fx)
        r = region(q[0], q[1], d, d) if 3 < d < 1500 else None
        if not r: continue
        A = np.asarray(PUFFS[n % 10][0].resize((d, d)).rotate(n * 47), np.float32)[r[1]] / 255
        hot = np.clip(A * (1 - u) * 1.6, 0, 1)[..., None]
        glow[r[0]] += hot * (np.array([2.2, .55, .04]) + hot * np.array([.5, .9, .35])) * .45
    for p, d, scale, u, seed in J["flashes"]:
        o = np.array(p); d = np.array(d); side = np.cross(d, [0, 0, 1]); side /= np.linalg.norm(side); up = np.cross(side, d)
        big = scale > 1
        jets = [(d, 2.1, .46), (d * .5 + up * .9, .55, .14), (d * .5 - up * .9, .5, .14), (d * .9 + up * .45, .9, .18), (d * .9 - up * .45, .9, .18)]
        if big: jets += [(side + d * .25, 1.25, .34), (-side + d * .25, 1.25, .34)]      # muzzle-brake side blasts
        rnd = random.Random(seed)
        for k, (v, L, wid) in enumerate(jets):
            L *= scale * (.65 + .6 * u) * rnd.uniform(.8, 1.15) * (1 if big else .62)
            a = proj(o); b = proj(o + v / np.linalg.norm(v) * L)
            if a and b: flame(glow, a, b, wid * scale * (1 + u) / a[2] * fx * (1 if big else .6), (1 - u) ** 1.4, seed + k)
        a = proj(o + d * .25 * scale)
        if a: blob(glow, a[0], a[1], .34 * scale / a[2] * fx * (1 + u), np.array([1.5, .8, .25]) * (1 - u) ** 2)
        for k in range(46 if big else 5):                                              # burning propellant sparks
            v = d * rnd.uniform(4, 16) + np.array([rnd.uniform(-4, 4) for _ in range(3)])
            t = u * (.20 if big else .05)
            p1 = o + v * t + np.array([0, 0, -4.9 * t * t]); p0 = p1 - v * .012
            a, b = proj(p0), proj(p1)
            if a and b: stroke(glow, None, a[:2], b[:2], max(.012 / b[2] * fx, .7), np.array([3.2, 1.5, .25]) * (1 - u), 0, add=True)
    for tail, head, size in J["tracers"]:
        a, b = proj(tail), proj(head)
        if a and b:
            stroke(glow, None, a[:2], b[:2], max(.030 * size / b[2] * fx, 1.2), np.array([3.0, .7, .12]), 0, add=True)
            stroke(glow, None, ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), b[:2], max(.012 * size / b[2] * fx, .7), np.array([1.5, 2.4, 1.6]), 0, add=True)

    # ---- bloom + filmic shoulder
    if glow.max() > 0:
        src = Image.fromarray((np.clip(glow / 3, 0, 1) * 255).astype(np.uint8)).resize((W // 4, H // 4), Image.BILINEAR)
        bloom = 0
        for rad, amt in ((3, .35), (12, .25), (34, .18)):
            bloom = bloom + amt * np.asarray(src.filter(ImageFilter.GaussianBlur(rad)).resize((W, H), Image.BILINEAR), np.float32) / 255 * 3
        e = glow + bloom * np.array([1.0, .72, .45], np.float32)
        img = img + (1 - np.clip(img, 0, 1)) * (1 - np.exp(-e * 1.25))
    out = np.clip(img, 0, 1) ** (1 / 2.2)
    y, x = np.ogrid[0:H, 0:W]
    out *= (1 - .16 * (((x - W / 2) / W) ** 2 + ((y - H / 2) / H) ** 2) * 2)[..., None]
    out += (NOISE[(int(J["f"] * 37) % 30):][:H // 4, :W // 4].repeat(4, 0).repeat(4, 1)[..., None] - .5) * .018
    frame = Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8)).convert("RGBA")
    (frame if os.environ.get("NOTITLE") else Image.alpha_composite(frame, TITLE)).convert("RGB").save(f"{DST}/f{name}.png", compress_level=1)

def stroke(buf, Z, p0, p1, rad, col, z, add):
    (x0, y0), (x1, y1) = p0, p1; pad = int(rad) + 2
    a, b = int(max(min(x0, x1) - pad, 0)), int(max(min(y0, y1) - pad, 0))
    c, d = int(min(max(x0, x1) + pad, W)), int(min(max(y0, y1) + pad, H))
    if c <= a or d <= b or (c - a) * (d - b) > 400000: return
    yy, xx = np.mgrid[b:d, a:c].astype(np.float32); vx, vy = x1 - x0, y1 - y0
    t = np.clip(((xx - x0) * vx + (yy - y0) * vy) / (vx * vx + vy * vy + 1e-6), 0, 1)
    cov = np.clip(rad - np.hypot(xx - x0 - t * vx, yy - y0 - t * vy) + .5, 0, 1)
    if add: buf[b:d, a:c] += (cov * (.35 + .65 * t))[..., None] * col
    else:
        cov = (cov * (Z[b:d, a:c] > z - .05))[..., None]; buf[b:d, a:c] = buf[b:d, a:c] * (1 - cov) + col * cov

def flame(glow, a, b, width, power, seed):
    """turbulent tongue of fire from screen point a to b: white-hot core, orange ragged edge"""
    x0, y0, x1, y1 = a[0], a[1], b[0], b[1]; L = math.hypot(x1 - x0, y1 - y0)
    if L < 3: return
    if L < width * 1.6:                     # jet seen nearly end-on: keep it round, not a flat slab
        width = max(L / 1.6, 2)
    pad = int(width * 2.2) + 4
    ax, ay = int(max(min(x0, x1) - pad, 0)), int(max(min(y0, y1) - pad, 0))
    cx, cy = int(min(max(x0, x1) + pad, W)), int(min(max(y0, y1) + pad, H))
    if cx <= ax or cy <= ay: return
    yy, xx = np.mgrid[ay:cy, ax:cx].astype(np.float32); ux, uy = (x1 - x0) / L, (y1 - y0) / L
    t = ((xx - x0) * ux + (yy - y0) * uy) / L; s = (-(xx - x0) * uy + (yy - y0) * ux) / max(width, 1)
    n = NOISE[((np.clip(t, 0, 1) * 120 + seed * 53) % 512).astype(int), ((s * 70 + 200 + seed * 29) % 512).astype(int)]
    prof = np.maximum(np.sin(np.clip(t * .86 + .07, 0, 1) * math.pi), 0) ** .7 * (1 - .55 * np.clip(t, 0, 1))
    dens = np.clip((prof + (n - .5) * 1.5 - np.abs(s + (n - .5) * .5)) * 1.7, 0, 1) * np.clip((2.1 - np.abs(s)) * 2, 0, 1) * np.clip(t * 5, 0, 1) * np.clip((1 - t) * 3, 0, 1)
    heat = np.clip(dens * (1.15 - t), 0, 1)
    glow[ay:cy, ax:cx] += (dens[..., None] * np.array([2.4, .62, .05]) + (heat ** 2)[..., None] * np.array([1.2, 2.0, 1.1])) * power

def blob(glow, x, y, r, col):
    a, b, c, d = int(max(x - r, 0)), int(max(y - r, 0)), int(min(x + r, W)), int(min(y + r, H))
    if c <= a or d <= b: return
    yy, xx = np.mgrid[b:d, a:c].astype(np.float32)
    glow[b:d, a:c] += (np.clip(1 - np.hypot(xx - x, yy - y) / r, 0, 1) ** 2.2)[..., None] * col

if __name__ == "__main__":
    want = [f"{SRC}/p{int(n):04d}.json" for n in sys.argv[3:]] or sorted(glob.glob(f"{SRC}/p*.json"))
    with Pool(4) as pool: pool.map(render_frame, want)
