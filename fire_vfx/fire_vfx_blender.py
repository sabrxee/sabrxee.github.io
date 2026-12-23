"""Anime fire aura: textures + live R6 scene. Blender 4.x+. Run from the Scripting tab, then press Space."""
import bpy, math, os
from mathutils import Vector

RES = 512
desk = os.path.join(os.path.expanduser("~"), "Desktop")
OUT = os.path.join(desk if os.path.isdir(desk) else os.path.expanduser("~"), "FireVFX")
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

def flame_mask(g, u, v):
    """Three hooked tongues. Stays inside the frame, so no clipping."""
    total = None
    for cx, base, height, width, bend, phase in (
            (0.50, 0.07, 0.86, 0.80, 0.085, 0.0),
            (0.34, 0.12, 0.52, 0.42, 0.070, 2.2),
            (0.66, 0.10, 0.60, 0.42, -0.075, 1.0)):
        t = g.sat(g.m("DIVIDE", g.sub(v, base), height))
        sway = g.mul(g.mul(g.m("SINE", g.add(g.mul(t, 6.0), phase)), t), bend)
        dx = g.m("ABSOLUTE", g.sub(g.sub(u, cx), sway))
        w = g.mul(g.mul(g.m("POWER", t, 0.5), g.m("POWER", g.sub(1.0, t), 1.15)), width)
        a = g.smooth(g.sub(w, dx), 0.0, 0.012)
        total = a if total is None else g.m("MAXIMUM", total, a)
    return total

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

def main_tex(g):
    a = flame_mask(g, g.u, g.v)
    inner = flame_mask(g, g.add(g.mul(g.sub(g.u, 0.5), 1.7), 0.5), g.add(g.mul(g.sub(g.v, 0.07), 1.55), 0.07))
    # Grey body, white-hot core: tinted by ColorSequence in Roblox.
    val = g.add(0.68, g.mul(inner, 0.32))
    g.output(g.rgb(val, val, val), a)

def detail_tex(g):
    n = g.seamless(g.u, g.mul(g.v, 1.0), 1.1, 3.7, 3.0)
    val = g.add(0.25, g.mul(g.smooth(n, 0.40, 0.62), 0.75))
    g.output(g.rgb(val, val, val), 1.0)

def warp_tex(g):
    r = g.smooth(g.seamless(g.u, g.v, 0.8, 11.3, 1.0), 0.2, 0.8)
    gr = g.smooth(g.seamless(g.u, g.v, 0.8, 27.9, 1.0), 0.2, 0.8)
    g.output(g.rgb(r, gr, 0.5), 1.0)

render_texture("VFX_Main", "MainTexture.png", main_tex)
render_texture("VFX_Detail", "DetailTexture.png", detail_tex)
render_texture("VFX_Warp", "WarpMap.png", warp_tex)

# ---------- Live scene: R6 rig + looping fire aura ----------
LOOP = 48                      # frames per seamless loop (24 fps)
sc = fresh_scene("VFX_FireLive")
sc.view_settings.view_transform = "Standard"
sc.render.film_transparent = False
sc.render.fps = 24
sc.frame_start, sc.frame_end = 1, LOOP
sc.world.use_nodes = True
sc.world.node_tree.nodes["Background"].inputs[0].default_value = (0.005, 0.002, 0.007, 1)

def drive(owner, path, expr, index=-1):
    fc = owner.driver_add(path) if index < 0 else owner.driver_add(path, index)
    fc.driver.expression = expr

def clock(g, expr=f"(frame-1)/{LOOP}"):
    n = g.new("ShaderNodeValue")
    drive(n.outputs[0], "default_value", expr)
    return n.outputs[0]

def blend(mat):
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED"
    return mat

# --- camera (slight 3/4 view) ---
YAW, PITCH, DIST = math.radians(20), math.radians(4), 30.0
TARGET = Vector((0, 0, 3.7))
view = Vector((math.sin(YAW)*math.cos(PITCH), -math.cos(YAW)*math.cos(PITCH), math.sin(PITCH)))
camera(sc, TARGET + view*DIST, 10.4, 720, 960)
sc.camera.rotation_euler = (math.pi/2 - PITCH, 0, YAW)
RIGHT = Vector((math.cos(YAW), math.sin(YAW), 0))
TOWARD = Vector((math.sin(YAW), -math.cos(YAW), 0))
def at(side, front, z):
    return RIGHT*side + TOWARD*front + Vector((0, 0, z))

# --- cel-shaded rig materials, lit by the fire ---
def cel(name, rgb, glow=1.0, size=None):
    g = Graph(name)
    geo = g.new("ShaderNodeNewGeometry")
    def dot(a, b):
        n = g.new("ShaderNodeVectorMath"); n.operation = "DOT_PRODUCT"
        g.put(n.inputs[0], a); g.put(n.inputs[1], b)
        return n.outputs["Value"]
    pos = g.new("ShaderNodeSeparateXYZ")
    g.nt.links.new(geo.outputs["Position"], pos.inputs[0])
    N = geo.outputs["Normal"]
    key = g.smooth(dot(N, tuple(Vector((-0.45, -0.7, 0.55)).normalized())), 0.30, 0.36)
    side = dot(N, tuple(RIGHT))
    rim = g.smooth(g.sub(1.0, g.m("ABSOLUTE", dot(N, geo.outputs["Incoming"]))), 0.45, 0.62)
    edge = g.smooth(g.m("ABSOLUTE", side), 0.55, 0.75)
    low = g.sat(g.sub(1.0, g.mul(pos.outputs[2], 0.2)))           # warmer near the ground
    flick = g.add(1.0, g.mul(g.m("SINE", g.mul(clock(g), TAU*5)), 0.09))
    hot = g.mul(g.mul(g.add(g.m("MAXIMUM", edge, rim), g.mul(low, 0.55)), flick), glow)
    out = []
    for i, fire in enumerate((1.0, 0.27, 0.025)):
        base = g.mul(rgb[i], g.add((0.07, 0.05, 0.08)[i], g.mul(key, (0.24, 0.19, 0.20)[i])))
        out.append(g.add(base, g.mul(hot, fire*(0.10 + 0.55*rgb[i]))))
    if size:                                     # ink lines along the box edges
        tc = g.new("ShaderNodeTexCoord")
        ob = g.new("ShaderNodeSeparateXYZ")
        g.nt.links.new(tc.outputs["Object"], ob.inputs[0])
        near = [g.m("GREATER_THAN", g.m("ABSOLUTE", ob.outputs[i]), size[i]/2 - 0.035) for i in range(3)]
        line = g.m("GREATER_THAN", g.add(g.add(near[0], near[1]), near[2]), 1.5)
        out = [g.mul(c, g.sub(1.0, g.mul(line, 0.85))) for c in out]
    return g.output(g.rgb(*out), 1.0)

GREY = (0.366, 0.361, 0.376)      # Medium stone grey, the Studio Rig Builder colour
skin = cel("R6_Grey", GREY)
ink = Graph("R6_Face").output((0.004, 0.002, 0.002), 1.0)

def mesh_obj(name, verts, faces, mat, smooth=False):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = smooth
    return link(sc, name, me)

def part(name, size, center, mat):
    sx, sy, sz = (d/2 for d in size)
    vs = [(x, y, z) for x in (-sx, sx) for y in (-sy, sy) for z in (-sz, sz)]
    fs = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    o = mesh_obj(name, vs, fs, cel("R6_" + name, GREY, size=size))
    o.location = center
    return o

def r6_head():
    """Classic head: 1.25 wide rounded cylinder."""
    R, H, B, SEG = 0.625, 1.25, 0.34, 48
    prof = [(R - B + B*math.cos(a), -H/2 + B + B*math.sin(a)) for a in [-math.pi/2 + i*math.pi/16 for i in range(9)]]
    prof += [(R - B + B*math.cos(a), H/2 - B + B*math.sin(a)) for a in [i*math.pi/16 for i in range(9)]]
    vs = [(r*math.cos(TAU*s/SEG), r*math.sin(TAU*s/SEG), z) for r, z in prof for s in range(SEG)]
    fs = [(j*SEG+s, j*SEG+(s+1) % SEG, (j+1)*SEG+(s+1) % SEG, (j+1)*SEG+s)
          for j in range(len(prof)-1) for s in range(SEG)]
    fs += [tuple(range(SEG))[::-1], tuple(range((len(prof)-1)*SEG, len(prof)*SEG))]
    o = mesh_obj("Head", vs, fs, skin, smooth=True)
    o.location = (0, 0, 4.5)
    return o

def on_head(name, pts, width):
    """A ribbon wrapped onto the front of the head (face decal)."""
    vs, fs = [], []
    for i, (x, z) in enumerate(pts):
        w = width(i / (len(pts)-1))
        for dz in (-w, w):
            vs.append((x, -math.sqrt(0.633**2 - x*x), 4.5 + z + dz))
        if i:
            k = 2*i
            fs.append((k-2, k, k+1, k-1))
    return mesh_obj(name, vs, fs, ink)

def parent_keep(child, parent, parent_loc):
    child.parent = parent
    child.location = Vector(child.location) - Vector(parent_loc)

def joint(name, loc, parent=None, parent_loc=(0, 0, 0)):
    e = link(sc, name, None)
    e.empty_display_size = 0.3
    e.location = loc
    if parent:
        parent_keep(e, parent, parent_loc)
    return e

def build_r6():
    """Exact R6 part sizes, pivots named after its Motor6Ds."""
    root = joint("RootJoint", (0, 0, 3))
    parent_keep(part("Torso", (2, 1, 2), (0, 0, 3), skin), root, (0, 0, 3))
    neck = joint("Neck", (0, 0, 4), root, (0, 0, 3))
    face = [r6_head()]
    for x in (-0.19, 0.19):
        face.append(on_head("Eye", [(x-0.055+0.011*i, 0.14) for i in range(11)],
                            lambda t: 0.105*math.sqrt(max(0.0, 1-(2*t-1)**2))))
    face.append(on_head("Mouth", [(-0.27+0.54*i/20, -0.15-0.14*math.sin(math.pi*i/20)) for i in range(21)],
                        lambda t: 0.012 + 0.016*math.sin(math.pi*t)))
    for o in face:
        parent_keep(o, neck, (0, 0, 4))
    limbs = [("Right Shoulder", "Right Arm", (-1.0, 0, 3.5), (-1.5, 0, 3)),
             ("Left Shoulder", "Left Arm", (1.0, 0, 3.5), (1.5, 0, 3)),
             ("Right Hip", "Right Leg", (-0.5, 0, 2.0), (-0.5, 0, 1)),
             ("Left Hip", "Left Leg", (0.5, 0, 2.0), (0.5, 0, 1))]
    joints = {}
    for jn, pn, pivot, center in limbs:
        hip = "Hip" in jn
        j = joint(jn, pivot, None if hip else root, (0, 0, 3))
        parent_keep(part(pn, (1, 1, 2), center, skin), j, pivot)
        joints[jn] = j
    # live idle
    w = f"sin((frame-1)*{TAU/LOOP:.6f})"
    drive(root, "location", f"3+0.035*{w}", 2)
    drive(neck, "rotation_euler", f"0.02+0.025*{w}", 0)
    for jn, sgn in (("Right Shoulder", 1), ("Left Shoulder", -1)):
        drive(joints[jn], "rotation_euler", f"{sgn}*(0.10+0.035*{w})", 1)

def load_studio_rig(path):
    """The real rig: Studio > Avatar > Rig Builder > R6 > Block Rig, right-click > Export Selection."""
    before = set(bpy.data.objects)
    with bpy.context.temp_override(scene=sc, view_layer=sc.view_layers[0]):
        if path.endswith(".fbx"):
            bpy.ops.import_scene.fbx(filepath=path)
        else:
            bpy.ops.wm.obj_import(filepath=path)
    new = [o for o in set(bpy.data.objects) - before]
    meshes = [o for o in new if o.type == "MESH" and "rootpart" not in o.name.lower()]
    for o in set(new) - set(meshes):
        if "rootpart" in o.name.lower():
            o.hide_render = o.hide_viewport = True
    sc.view_layers[0].update()
    pts = [o.matrix_world @ Vector(c) for o in meshes for c in o.bound_box]
    lo = Vector([min(p[k] for p in pts) for k in range(3)])
    hi = Vector([max(p[k] for p in pts) for k in range(3)])
    fit = 5.125/(hi.z - lo.z)                       # R6 height in studs
    root = link(sc, "StudioR6", None)
    for o in new:
        if o.parent not in new:
            o.parent = root
    mid = (lo + hi)/2
    root.scale = (fit, fit, fit)
    root.rotation_euler.z = math.pi                 # Roblox faces -Z, this camera looks at -Y
    root.location = (mid.x*fit, mid.y*fit, -lo.z*fit)
    for o in meshes:
        if not o.data.materials or not any(m and m.use_nodes and any(n.type == "TEX_IMAGE" for n in m.node_tree.nodes) for m in o.data.materials):
            o.data.materials.clear(); o.data.materials.append(skin)

found = [f for f in (os.path.join(OUT, "R6.obj"), os.path.join(OUT, "R6.fbx")) if os.path.isfile(f)]
if found:
    load_studio_rig(found[0])
else:
    build_r6()                                      # stand-in at R6 part sizes

# --- cel flames: warped shape + rising noise + 3 colour bands ---
def flame_mat(name, seed, speed, opacity=1.0, strength=1.0, fade=None, clk=f"(frame-1)/{LOOP}",
              bands=((0.55, 0.006, 0.0), (1.0, 0.13, 0.0), (1.0, 0.50, 0.015), (1.0, 0.88, 0.42))):
    g = Graph(name)
    T = clock(g, clk)
    up1 = g.sub(g.v, g.mul(T, speed))            # integer speeds keep the loop seamless
    up2 = g.sub(g.v, g.mul(T, speed + 1))
    off = seed*0.173
    wx = g.sub(g.seamless(g.add(g.u, off), up1, 0.55, 11.3, 1.0), 0.5)
    wy = g.sub(g.seamless(g.add(g.u, off), up1, 0.55, 27.9, 1.0), 0.5)
    amp = g.smooth(g.v, 0.05, 0.55)
    u = g.add(g.u, g.mul(wx, g.mul(amp, 0.34)))
    v = g.add(g.v, g.mul(wy, g.mul(amp, 0.16)))
    field = None
    for cx, base, height, width, bend, phase in ((0.50, 0.08, 0.84, 0.74, 0.07, 0.0),
                                                 (0.34, 0.11, 0.52, 0.40, 0.08, 2.2),
                                                 (0.67, 0.10, 0.62, 0.40, -0.08, 1.0)):
        t = g.sat(g.m("DIVIDE", g.sub(v, base), height))
        sway = g.mul(g.mul(g.m("SINE", g.add(g.add(g.mul(t, 6.0), phase + seed), g.mul(T, -TAU*2))), t), bend)
        dx = g.m("ABSOLUTE", g.sub(g.sub(u, cx), sway))
        wid = g.mul(g.mul(g.m("POWER", t, 0.55), g.m("POWER", g.sub(1.0, t), 1.1)), width)
        f = g.sub(wid, dx)
        field = f if field is None else g.m("MAXIMUM", field, f)
    d = g.seamless(g.add(g.mul(u, 2.0), off), g.sub(up2, off), 0.75, 3.7, 1.5)
    field = g.add(field, g.mul(g.sub(d, 0.52), g.mul(g.smooth(g.v, 0.12, 0.75), 0.42)))
    frame = g.mul(g.smooth(g.v, 0.04, 0.25), g.smooth(g.m("ABSOLUTE", g.sub(g.u, 0.5)), 0.49, 0.40))
    frame = g.mul(frame, g.smooth(g.v, 0.99, 0.90))
    a = g.mul(g.mul(g.smooth(field, 0.004, 0.012), frame), opacity)
    if fade:
        a = g.mul(a, clock(g, fade))
    col = list(bands[0])
    for band, lo in zip(bands[1:], (0.045, 0.092, 0.150)):
        k = g.smooth(g.sub(field, g.mul(g.v, 0.07)), lo, lo+0.007)
        col = [g.add(col[i], g.mul(k, g.sub(band[i], col[i]))) for i in range(3)]
    return blend(g.output(g.rgb(*col), a, strength))

def card(name, w, h, side, front, base_z, mat):
    o = quad(sc, name, w, h, mat, at(side, front, base_z + h/2 - 0.08*h))
    o.rotation_euler.z = YAW
    return o

def radial(name, w, h, loc, color, power, opacity, flat=False):
    g = Graph(name)
    du, dv = g.sub(g.u, 0.5), g.sub(g.v, 0.5)
    dist = g.m("SQRT", g.add(g.mul(du, du), g.mul(dv, dv)))
    halo = g.m("POWER", g.sat(g.sub(1.0, g.mul(dist, 2.0))), power)
    flick = g.add(1.0, g.mul(g.m("SINE", g.mul(clock(g), TAU*4)), 0.1))
    o = quad(sc, name, w, h, blend(g.output(color, g.mul(g.mul(halo, flick), opacity))), loc)
    o.rotation_euler = (math.pi/2 if flat else 0, 0, YAW)
    return o

radial("Glow", 13, 14, at(0, -4, 3.4), (0.55, 0.045, 0.002), 2.4, 0.6)
radial("Pool", 9, 9, (0, 0, 0.0), (1.0, 0.24, 0.005), 1.7, 0.85, flat=True)
radial("HotCore", 4.6, 4.6, (0, 0, 0.01), (1.0, 0.55, 0.05), 1.2, 0.8, flat=True)
radial("Shadow", 4.4, 2.6, (0, 0, 0.02), (0.004, 0.0, 0.0), 0.8, 0.85, flat=True)

# side offset, depth (+ is toward camera), base height, width, height, scroll speed
for i, (side, front, z, w, h, spd) in enumerate((
        (0.1, -1.6, 0.6, 6.4, 9.0, 1), (-1.8, -1.2, 0.2, 3.9, 6.8, 2), (1.8, -1.3, 0.2, 3.9, 6.3, 2),
        (-0.9, -0.9, 0.3, 3.2, 6.2, 2), (1.0, -0.8, 0.3, 3.1, 6.7, 2),
        (-2.1, 0.2, 0.0, 2.2, 3.7, 2), (2.1, 0.1, 0.0, 2.2, 3.5, 2),
        (-1.5, 1.3, -0.1, 1.5, 2.2, 3), (1.6, 1.2, -0.1, 1.4, 2.0, 3))):
    card(f"Flame{i}", w, h, side, front, z, flame_mat(f"Flame{i}", i+1, spd, 0.97))

def rnd(i, k):
    return math.modf(abs(math.sin(i*12.9898 + k*78.233)*43758.5453))[0]

# rising flame licks that detach and burn out
for i in range(14):
    phase = f"((frame-1)/{LOOP}+{rnd(i,1):.3f})%1"
    side = (rnd(i, 2) - 0.5)*4.4
    z0 = 0.6 + 2.4*rnd(i, 3)
    mat = flame_mat(f"Lick{i}", 20+i, 2, 0.8, 1.0, fade=f"min(1,({phase})*6)*(1-({phase}))", clk=f"(frame-1)/{LOOP}")
    o = card(f"Lick{i}", 0.55, 1.9, side, -0.7 - rnd(i, 4), z0, mat)
    drive(o, "location", f"{o.location.z:.3f}+2.8*(({phase}))", 2)
    for ax in (0, 2):
        drive(o, "scale", f"1.1-0.75*(({phase}))", ax)

# embers: spiral upward and twinkle
emb = blend(Graph("Ember").output((1.0, 0.45, 0.04), 1.0, 2.2))
for i in range(90):
    s = 0.025 + 0.05*rnd(i, 7)
    side, front = (rnd(i, 1)-0.5)*5.6, (rnd(i, 4)-0.55)*3.0
    e = mesh_obj(f"Ember{i}", [(0, 0, -s*2.2), (s/1.6, 0, 0), (0, 0, s*2.2), (-s/1.6, 0, 0)], [(0, 1, 2, 3)], emb)
    base = at(side, front, 0.0)
    e.location = base
    e.rotation_euler = (0, (rnd(i, 5)-0.5)*0.8, YAW)
    phase = f"(((frame-1)/{LOOP}+{rnd(i,2):.3f})%1)"
    wob = f"0.35*sin({phase}*{TAU*2:.4f}+{rnd(i,6)*TAU:.3f})"
    drive(e, "location", f"{base.x:.3f}+{RIGHT.x:.3f}*{wob}", 0)
    drive(e, "location", f"{base.y:.3f}+{RIGHT.y:.3f}*{wob}", 1)
    drive(e, "location", f"0.2+{5.0+3.5*rnd(i,3):.3f}*{phase}", 2)
    for ax in range(3):
        drive(e, "scale", f"min(1,{phase}*8)*(1-{phase})*1.5", ax)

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

def shot(frame, path):
    sc.frame_set(frame)
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True, scene=sc.name)
    bloom(path)

sc.render.engine = "CYCLES"
sc.cycles.samples = 64
sc.render.resolution_x, sc.render.resolution_y = 1440, 1920
if bpy.context.window:                          # animation only updates for the active scene
    bpy.context.window.scene = sc
shot(13, os.path.join(OUT, "Preview.png"))
sc.render.resolution_x, sc.render.resolution_y = 900, 1200
sc.cycles.samples = 24
if os.environ.get("FIRE_LOOP"):                 # optional: render the whole loop
    os.makedirs(os.path.join(OUT, "loop"), exist_ok=True)
    for f in range(1, LOOP+1):
        shot(f, os.path.join(OUT, "loop", f"{f:03d}.png"))

# make the viewport live: EEVEE, camera view, rendered shading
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
sc.render.resolution_x, sc.render.resolution_y = 1440, 1920
sc.cycles.samples = 64
if bpy.app.background:                          # deliverable .blend holds only the live scene
    for other in [x for x in bpy.data.scenes if x != sc]:
        bpy.data.scenes.remove(other)
    bpy.data.orphans_purge(do_recursive=True)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "FireAura_R6.blend"), copy=True)
print("Exported to", OUT)
