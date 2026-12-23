"""Anime fire EXPLOSION (no rig). Blender 4.x+. Run from the Scripting tab, then press Space."""
import bpy, math, os
from mathutils import Vector

RES = 512
desk = os.path.join(os.path.expanduser("~"), "Desktop")
OUT = os.path.join(desk if os.path.isdir(desk) else os.path.expanduser("~"), "FireExplosionVFX")
os.makedirs(OUT, exist_ok=True)
TAU = math.tau

def fresh_scene(name):
    old = bpy.data.scenes.get(name)
    if old:
        for o in list(old.objects):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.scenes.remove(old)
    sc = bpy.data.scenes.new(name)
    sc.render.engine = "CYCLES"
    sc.cycles.samples = 16
    sc.cycles.use_denoising = False
    sc.cycles.transparent_max_bounces = 64
    sc.render.film_transparent = True
    sc.render.dither_intensity = 0
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    sc.world = bpy.data.worlds.new(name)
    sc.world.color = (0, 0, 0)
    return sc

def link(sc, name, data):
    o = bpy.data.objects.new(name, data)
    sc.collection.objects.link(o)
    return o

def quad(sc, name, w, h, mat, loc=(0, 0, 0)):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(-w/2, 0, -h/2), (w/2, 0, -h/2), (w/2, 0, h/2), (-w/2, 0, h/2)], [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new(name="UVMap")
    for i, c in enumerate([(0, 0), (1, 0), (1, 1), (0, 1)]):
        uv.data[i].uv = c
    me.materials.append(mat)
    o = link(sc, name, me)
    o.location = loc
    return o

def camera(sc, loc, scale, w, h):
    cam = bpy.data.cameras.new("Cam")
    cam.type = "ORTHO"
    cam.ortho_scale = scale
    o = link(sc, "Cam", cam)
    o.location = loc
    o.rotation_euler = (math.pi/2, 0, 0)
    sc.camera = o
    sc.render.resolution_x, sc.render.resolution_y = w, h

class Graph:
    """Tiny node-building helper."""
    def __init__(self, name):
        self.mat = bpy.data.materials.new(name)
        self.mat.use_nodes = True
        self.nt = self.mat.node_tree
        self.nt.nodes.clear()
        self.uvnode = self.new("ShaderNodeUVMap")
        self.uvnode.uv_map = "UVMap"
        sep = self.new("ShaderNodeSeparateXYZ")
        self.nt.links.new(self.uvnode.outputs[0], sep.inputs[0])
        self.u, self.v = sep.outputs[0], sep.outputs[1]
    def new(self, t):
        return self.nt.nodes.new(t)
    def put(self, sock, val):
        if isinstance(val, (int, float, tuple)):
            if isinstance(val, tuple) and len(sock.default_value) == 4: val = (*val[:3], 1.0)
            sock.default_value = val
        else:
            self.nt.links.new(val, sock)
    def m(self, op, a, b=0.0):
        n = self.new("ShaderNodeMath")
        n.operation = op
        self.put(n.inputs[0], a)
        self.put(n.inputs[1], b)
        return n.outputs[0]
    def add(self, a, b): return self.m("ADD", a, b)
    def sub(self, a, b): return self.m("SUBTRACT", a, b)
    def mul(self, a, b): return self.m("MULTIPLY", a, b)
    def sat(self, a): return self.m("MINIMUM", self.m("MAXIMUM", a, 0.0), 1.0)
    def smooth(self, x, lo, hi):
        n = self.new("ShaderNodeMapRange")
        n.interpolation_type = "SMOOTHSTEP"
        self.put(n.inputs[0], x)
        n.inputs[1].default_value, n.inputs[2].default_value = lo, hi
        return n.outputs[0]
    def seamless(self, u, v, radius, offset, detail=2.0):
        """4D noise on a torus: tiles perfectly on both axes."""
        au, av = self.mul(u, TAU), self.mul(v, TAU)
        c = self.new("ShaderNodeCombineXYZ")
        self.put(c.inputs[0], self.add(self.mul(self.m("COSINE", au), radius), offset))
        self.put(c.inputs[1], self.add(self.mul(self.m("SINE", au), radius), offset))
        self.put(c.inputs[2], self.add(self.mul(self.m("COSINE", av), radius), offset))
        n = self.new("ShaderNodeTexNoise")
        n.noise_dimensions = "4D"
        self.put(n.inputs["Vector"], c.outputs[0])
        self.put(n.inputs["W"], self.add(self.mul(self.m("SINE", av), radius), offset))
        n.inputs["Scale"].default_value = 1.0
        n.inputs["Detail"].default_value = detail
        return n.outputs["Fac"]
    def rgb(self, r, g, b):
        c = self.new("ShaderNodeCombineXYZ")
        for s, val in zip(c.inputs, (r, g, b)):
            self.put(s, val)
        return c.outputs[0]
    def output(self, color, alpha, strength=1.0):
        em = self.new("ShaderNodeEmission")
        self.put(em.inputs["Color"], color)
        self.put(em.inputs["Strength"], strength)
        tr = self.new("ShaderNodeBsdfTransparent")
        mix = self.new("ShaderNodeMixShader")
        self.put(mix.inputs[0], alpha)
        self.nt.links.new(tr.outputs[0], mix.inputs[1])
        self.nt.links.new(em.outputs[0], mix.inputs[2])
        out = self.new("ShaderNodeOutputMaterial")
        self.nt.links.new(mix.outputs[0], out.inputs[0])
        return self.mat

def render_texture(name, filename, build, raw=True):
    sc = fresh_scene(name)
    sc.view_settings.view_transform = "Raw" if raw else "Standard"
    sc.cycles.filter_width = 1.0
    g = Graph(name)
    build(g)
    quad(sc, name, 1, 1, g.mat)
    camera(sc, (0, -5, 0), 1.0, RES, RES)
    sc.render.filepath = os.path.join(OUT, filename)
    bpy.ops.render.render(write_still=True, scene=sc.name)

def bloom(path):
    """Glow pass that behaves the same in every Blender version."""
    import numpy as np
    img = bpy.data.images.load(path, check_existing=False)
    w, h = img.size
    px = np.empty(w*h*4, np.float32); img.pixels.foreach_get(px)
    a = px.reshape(h, w, 4)
    rgb = a[..., :3]
    bright = rgb*np.clip((rgb.max(axis=2, keepdims=True)-0.55)/0.45, 0, 1)
    def blur(x, r):
        for ax in (0, 1):
            for _ in range(3):
                pad = [(r+1, r) if k == ax else (0, 0) for k in range(3)]
                c = np.cumsum(np.pad(x, pad, mode="edge"), axis=ax, dtype=np.float64)
                n = x.shape[ax]
                x = ((np.take(c, range(2*r+1, 2*r+1+n), ax) - np.take(c, range(n), ax))/(2*r+1)).astype(np.float32)
        return x
    glow = blur(bright, max(2, w//150))*0.45 + blur(bright, w//40)*0.40 + blur(bright, w//14)*0.30
    a[..., :3] = 1 - (1-rgb)*(1-np.clip(glow, 0, 1))
    img.pixels.foreach_set(a.ravel()); img.filepath_raw = path; img.file_format = "PNG"; img.save()
    bpy.data.images.remove(img)

N, FPS = 40, 30
FIRE = ((0.45, 0.006, 0.0), (1.0, 0.11, 0.0), (1.0, 0.46, 0.012), (1.0, 0.90, 0.50))

def radius_of(g):
    du, dv = g.sub(g.u, 0.5), g.sub(g.v, 0.5)
    return du, dv, g.m("SQRT", g.add(g.mul(du, du), g.mul(dv, dv)))

def puff_field(g, seed, age):
    """Signed field of a turbulent fire ball; >0 is inside. Holes eat it as age rises."""
    roll = g.mul(age, 0.35)
    wx = g.sub(g.seamless(g.u, g.sub(g.v, roll), 0.6, 11.3 + seed, 1.0), 0.5)
    wy = g.sub(g.seamless(g.u, g.sub(g.v, roll), 0.6, 27.9 + seed, 1.0), 0.5)
    du, dv = g.add(g.sub(g.u, 0.5), g.mul(wx, 0.20)), g.add(g.sub(g.v, 0.5), g.mul(wy, 0.20))
    dist = g.m("SQRT", g.add(g.mul(du, du), g.mul(dv, dv)))
    n = g.seamless(g.add(g.u, wx), g.sub(g.add(g.v, wy), roll), 0.9, 3.7 + seed, 2.0)
    f = g.add(g.sub(0.33, dist), g.mul(g.sub(n, 0.5), 0.38))
    return g.sub(f, g.mul(g.mul(age, age), 0.30)), n

# ---------- exported textures (grey/white, tinted in Roblox) ----------
def burst_tex(g):
    f, _ = puff_field(g, 1.0, 0.1)
    core = g.smooth(f, 0.08, 0.10)
    edge = g.smooth(radius_of(g)[2], 0.49, 0.44)
    val = g.add(0.68, g.mul(core, 0.32))
    g.output(g.rgb(val, val, val), g.mul(g.smooth(f, 0.0, 0.01), edge))

def detail_tex(g):
    val = g.add(0.25, g.mul(g.smooth(g.seamless(g.u, g.v, 1.1, 3.7, 3.0), 0.40, 0.62), 0.75))
    g.output(g.rgb(val, val, val), 1.0)

def warp_tex(g):
    r = g.smooth(g.seamless(g.u, g.v, 0.8, 11.3, 1.0), 0.2, 0.8)
    gr = g.smooth(g.seamless(g.u, g.v, 0.8, 27.9, 1.0), 0.2, 0.8)
    g.output(g.rgb(r, gr, 0.5), 1.0)

for nm, fn, raw in (("MainTexture", burst_tex, True), ("DetailTexture", detail_tex, True),
                    ("WarpMap", warp_tex, True)):
    render_texture("VFX_" + nm, nm + ".png", fn, raw)

# ---------- live explosion scene ----------
sc = fresh_scene("VFX_Explosion")
sc.view_settings.view_transform = "Standard"
sc.render.film_transparent = False
sc.render.fps = FPS
sc.frame_start, sc.frame_end = 1, N
sc.world.use_nodes = True
sc.world.node_tree.nodes["Background"].inputs[0].default_value = (0.006, 0.003, 0.009, 1)
camera(sc, (0, -30, 0.6), 13.0, 640, 640)

def drive(owner, path, expr, index=-1):
    fc = owner.driver_add(path) if index < 0 else owner.driver_add(path, index)
    fc.driver.expression = expr

def value(g, expr):
    n = g.new("ShaderNodeValue")
    drive(n.outputs[0], "default_value", expr)
    return n.outputs[0]

def age_expr(start, life):
    return f"min(max((frame-{start})/{life},0),1)"

def alive(g, start, life):
    return value(g, f"(frame>={start})*(frame<{start + life})")

def finish(g, color, alpha, strength=1.0):
    mat = g.output(color, alpha, strength)
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED"
    return mat

def bands(g, f, age, levels=(0.03, 0.08, 0.14)):
    col = list(FIRE[0])
    for band, lo in zip(FIRE[1:], levels):
        k = g.smooth(g.sub(f, g.mul(age, 0.13)), lo, lo + 0.007)
        col = [g.add(col[i], g.mul(k, g.sub(band[i], col[i]))) for i in range(3)]
    return col

def rnd(i, k):
    return math.modf(abs(math.sin(i*12.9898 + k*78.233)*43758.5453))[0]

def puff(name, seed, start, life, origin, travel, size, depth, smoke=False):
    """A fire ball that bursts outward with ease-out, swells, then burns away."""
    g = Graph(name)
    p = age_expr(start, life)
    age = value(g, p)
    f, _ = puff_field(g, seed, age)
    a = g.mul(g.smooth(f, 0.0, 0.01), g.smooth(radius_of(g)[2], 0.49, 0.44))
    a = g.mul(a, alive(g, start, life))
    if smoke:
        lit = g.smooth(f, 0.07, 0.09)
        col = [g.add(c, g.mul(lit, d)) for c, d in ((0.018, 0.05), (0.008, 0.012), (0.012, 0.0))]
        a = g.mul(a, 0.9)
    else:
        col = bands(g, f, age)
    o = quad(sc, name, 1, 1, finish(g, g.rgb(*col), a), (origin[0], depth, origin[1]))
    ease = f"(1-pow(1-{p},3))"
    drive(o, "location", f"{origin[0]:.3f}+{travel[0]:.3f}*{ease}", 0)
    drive(o, "location", f"{origin[1]:.3f}+{travel[1]:.3f}*{ease}+{1.1 if smoke else 0.5}*{p}*{p}", 2)
    for ax in (0, 2):
        drive(o, "scale", f"{size:.3f}*(0.35+0.65*{ease})", ax)
    o.rotation_euler.y = (rnd(seed, 3) - 0.5)*1.2
    return o

# smoke behind, then the fireball, then the hot centre
for i in range(9):
    a = TAU*i/9 + rnd(i, 1)*0.5
    puff(f"Smoke{i}", 40 + i, 9 + i % 3, 30, (math.cos(a)*1.0, math.sin(a)*0.8),
         (math.cos(a)*2.6, math.sin(a)*2.2), 3.6 + rnd(i, 2), 1.5 + i*0.01, smoke=True)
for i in range(13):
    a = TAU*i/13 + rnd(i, 5)*0.6
    r = 1.6 + 1.7*rnd(i, 6)
    puff(f"Fire{i}", i + 2, 4 + i % 3, 23 + int(8*rnd(i, 7)), (math.cos(a)*0.3, math.sin(a)*0.3),
         (math.cos(a)*r, math.sin(a)*r*0.85), 4.6 + 2.2*rnd(i, 8), 0.5 - i*0.02)
puff("CoreBig", 30, 4, 22, (0, 0), (0, 0.3), 10.0, 0.1)
puff("CoreHot", 31, 3, 15, (0, 0), (0, 0.2), 6.8, -0.3)

# anime flash star: spikes on frames 2-9
def star(name, start, life, size, color, spikes, depth, strength):
    g = Graph(name)
    p = age_expr(start, life)
    age = value(g, p)
    du, dv, d = radius_of(g)
    ang = g.m("ARCTAN2", dv, du)
    ray = g.m("POWER", g.m("ABSOLUTE", g.m("COSINE", g.mul(ang, spikes/2))), 14.0)
    ray2 = g.m("POWER", g.m("ABSOLUTE", g.m("SINE", g.mul(ang, spikes*0.8))), 30.0)
    reach = g.add(g.add(0.10, g.mul(ray, 0.38)), g.mul(ray2, 0.24))
    a = g.smooth(g.sub(g.mul(reach, g.sub(1.0, g.mul(age, 0.6))), d), 0.0, 0.012)
    a = g.mul(g.mul(a, alive(g, start, life)), g.sub(1.0, g.mul(age, age)))
    o = quad(sc, name, size, size, finish(g, g.rgb(*color), a, strength), (0, depth, 0))
    for ax in (0, 2):
        drive(o, "scale", f"0.5+0.8*{p}", ax)

star("StarOuter", 2, 9, 13.0, (1.0, 0.35, 0.01), 10, -1.0, 1.2)
star("StarCore", 1, 6, 8.0, (1.0, 0.95, 0.70), 8, -1.2, 2.0)

# light bloom around the blast
g = Graph("Halo")
halo = g.m("POWER", g.sat(g.sub(1.0, g.mul(radius_of(g)[2], 2.0))), 2.0)
power = value(g, "min(max((frame-1)/3,0),1)*pow(min(max((40-frame)/37,0),1),2)")
quad(sc, "Halo", 16, 16, finish(g, g.rgb(1.0, 0.16, 0.006), g.mul(halo, power)), (0, 3, 0))

# streaking sparks with gravity
for i in range(80):
    start, life = 3 + int(rnd(i, 1)*4), 16 + int(rnd(i, 2)*16)
    a, speed = TAU*rnd(i, 3), 3.0 + 3.6*rnd(i, 4)
    vx, vz = math.cos(a)*speed, math.sin(a)*speed
    s = 0.03 + 0.05*rnd(i, 5)
    g = Graph(f"Spark{i}")
    mat = finish(g, g.rgb(1.0, 0.55 + 0.4*rnd(i, 6), 0.08), alive(g, start, life), 2.4)
    o = quad(sc, f"Spark{i}", 1, 1, mat, (0, -1.5, 0))
    for vert, co in zip(o.data.vertices, [(0, 0, -1), (0.16, 0, 0), (0, 0, 1), (-0.16, 0, 0)]):
        vert.co = co
    p = age_expr(start, life)
    drive(o, "location", f"{vx:.3f}*(1-pow(1-{p},3))", 0)
    drive(o, "location", f"{vz:.3f}*(1-pow(1-{p},3))-2.2*{p}*{p}", 2)
    o.rotation_euler.y = math.atan2(vx, vz)
    drive(o, "scale", f"{s:.3f}*(1-{p})*2", 0)
    drive(o, "scale", f"{s*9:.3f}*pow(1-{p},2)+0.02", 2)

sc.render.engine = "CYCLES"
sc.cycles.samples = 8
if bpy.context.window:                       # animation only updates for the active scene
    bpy.context.window.scene = sc

def shot(frame, path):
    sc.frame_set(frame)
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True, scene=sc.name)
    bloom(path)

shot(10, os.path.join(OUT, "Preview.png"))
if os.environ.get("FIRE_LOOP"):              # optional: render every frame
    os.makedirs(os.path.join(OUT, "frames"), exist_ok=True)
    for f in range(1, N + 1):
        shot(f, os.path.join(OUT, "frames", f"{f:03d}.png"))

for engine in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):
    try:
        sc.render.engine = engine
        break
    except TypeError:
        pass
sc.frame_set(1)
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type == "VIEW_3D":
            area.spaces.active.shading.type = "RENDERED"
            area.spaces.active.region_3d.view_perspective = "CAMERA"
            area.spaces.active.overlay.show_overlays = False
if bpy.app.background:                       # deliverable .blend holds only the live scene
    for other in [x for x in bpy.data.scenes if x != sc]:
        bpy.data.scenes.remove(other)
    bpy.data.orphans_purge(do_recursive=True)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "FireExplosion.blend"), copy=True)
print("Exported to", OUT)
