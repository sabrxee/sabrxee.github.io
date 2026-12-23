"""Preview film: drive with dirt, brake to a stop, traverse, fire the .50 cal then the 76 mm.
Run after build.py:  python3 animate.py OUTDIR [frame numbers...]   -> OUTDIR/f####.png
1080p, 30 fps (375 frames). The timeline is authored at 24 fps and sampled between frames. Existing frames are skipped."""
import bpy, bmesh, math, os, random, sys
from mathutils import Vector, Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1]; ONLY = [int(a) for a in sys.argv[2:]]
FPS, END = 24, 300
BRAKE0, STOP, CUT, MG0, MG1, FIRE = 78, 126, 132, 170, 214, 244
bpy.ops.wm.open_mainfile(filepath=os.path.join(HERE, "out", "sherman.blend"))
SC = bpy.context.scene; random.seed(7)
O = bpy.data.objects
for n in ("Projectile", "Casing", "Primer"): O[n].hide_render = True
for o in list(O):
    if o.type in ('LIGHT', 'CAMERA') or o.name.startswith("gnd"): bpy.data.objects.remove(o)

def smooth(a, b, f):
    t = min(max((f - a) / (b - a), 0), 1); return t * t * (3 - 2 * t)

# ---------------------------------------------------------- rig
root = O.new("Root", None); SC.collection.objects.link(root)
bpy.context.view_layer.update()
def reparent(c, p):
    m = c.matrix_world.copy(); c.parent = p; c.matrix_parent_inverse = Matrix(); c.matrix_world = m
running = [o for o in O if o.name.startswith(("Track", "Bogie", "Sprocket", "Idler", "Roller"))]
hull = O["Hull"]; reparent(hull, root)
for o in running:
    if not o.name.startswith("RoadWheel"): reparent(o, root)
bpy.context.view_layer.update()
base = {o.name: o.location.copy() for o in O}

# track links are re-posed along the belt every frame
ROLL = [(1.93, .87, .09), (.69, .83, .14), (-.69, .83, .14), (-1.93, .87, .09)]
def track_path():
    circles = [(2.60, .73, .315), (1.69, .345, .292), (-1.69, .345, .292), (-2.55, .66, .315)]
    pts = [Vector((y + r * math.cos(2 * math.pi * i / 90), z + r * math.sin(2 * math.pi * i / 90))) for y, z, r in circles for i in range(90)]
    pts += [Vector((y, z + r + .02)) for y, z, r in ROLL]
    pts.sort(key=lambda p: (p.x, p.y))
    def half(seq):
        h = []
        for p in seq:
            while len(h) > 1 and (h[-1] - h[-2]).cross(p - h[-2]) <= 0: h.pop()
            h.append(p)
        return h[:-1]
    return half(pts) + half(pts[::-1])
path = track_path(); segs = [(path[i], path[(i + 1) % len(path)]) for i in range(len(path))]
TOTAL = sum((b - a).length for a, b in segs); N = round(TOTAL / .1524); PITCH = TOTAL / N
def frame_at(s):
    s %= TOTAL
    for a, b in segs:
        L = (b - a).length
        if s <= L and L > 0: break
        s -= L
    t = (b - a).normalized(); p = a.lerp(b, min(s / L, 1))
    fwd = Vector((0, t.x, t.y)); out = Vector((0, t.y, -t.x))
    M = Matrix((fwd.cross(out), fwd, out)).transposed().to_4x4(); M.translation = (0, p.x, p.y)
    return M
track = O["TrackR"].data
NV = len(track.vertices) // N
local = [(frame_at((i // NV) * PITCH).inverted() @ v.co) for i, v in enumerate(track.vertices)]
O["TrackL"].data = track
def pose_track(dist):
    Ms = [frame_at(i * PITCH - dist) for i in range(N)]
    for i, v in enumerate(track.vertices): v.co = Ms[i // NV] @ local[i]
    track.update()

# ---------------------------------------------------------- motion
V = 5.0   # m/s
def speed(f): return V * (1 - smooth(BRAKE0, STOP, f))
DIST = [0]
for f in range(1, END + 1): DIST.append(DIST[-1] + speed(f) / FPS)
Y0 = -DIST[-1]

def dist(f):
    i = min(int(f), END - 1); return DIST[i] + (DIST[i + 1] - DIST[i]) * (f - i)
def ring(t, freq, damp): return math.exp(-damp * t) * math.sin(2 * math.pi * freq * t) if t > 0 else 0.0
def pose(f):
    d = dist(f); root.location = (0, Y0 + d, 0)
    moving = speed(f) / V
    brake = math.sin(math.pi * min(max((f - BRAKE0) / (STOP - BRAKE0), 0), 1))
    pitch = -.030 * brake ** 1.5 + .022 * ring((f - STOP + 6) / FPS, 1.4, 2.4)
    pitch += .0035 * moving * math.sin(f * 1.7) + .048 * ring((f - FIRE) / FPS, 1.5, 2.6)
    bob = .012 * moving * (math.sin(f * 1.3) + .5 * math.sin(f * 2.9))
    R = Matrix.Rotation(pitch, 3, 'X'); P = Vector((0, 0, 1.0))
    hull.rotation_euler = (pitch, 0, 0); hull.location = base["Hull"] + P - R @ P + Vector((0, 0, bob))
    for o in running:
        kind = o.name.rstrip("0123456789")[:-1]
        r = {"RoadWheel": .262, "Sprocket": .315, "Idler": .265, "Roller": .12}.get(kind)
        if r: o.rotation_euler = (-d / r, 0, 0)
        if kind == "Bogie": o.rotation_euler = (.018 * moving * math.sin(f * .9 + o.location.y * 3) - .3 * pitch, 0, 0)
    pose_track(d)
    O["Turret"].rotation_euler.z = math.radians(-20) * smooth(134, 166, f)
    O["Mantlet"].rotation_euler.x = math.radians(3) * smooth(218, 236, f)
    t = (f - FIRE) / FPS
    kick = 0 if t < 0 else (.34 * min(t / .06, 1) if t < .12 else .34 * (1 - smooth(.12, .8, t)))
    O["Barrel"].location = base["Barrel"] + Vector((0, -kick, 0))
    if "M2Browning" in O:
        O["M2Browning"].location = base["M2Browning"] + Vector((0, -.018 * (MG0 <= f < MG1 and int(f) % 3 == 0), 0))

# ---------------------------------------------------------- materials
def emit(name, col, power):
    m = bpy.data.materials.new(name); m.use_nodes = True; N_ = m.node_tree.nodes; N_.clear()
    e = N_.new('ShaderNodeEmission'); e.inputs[0].default_value = (*col, 1); e.inputs[1].default_value = power
    out = N_.new('ShaderNodeOutputMaterial'); m.node_tree.links.new(e.outputs[0], out.inputs[0]); return m

def puff_mat(name, col, glow=0.0):
    """soft-edged, noisy, fading ball: object alpha comes from Object Color"""
    m = bpy.data.materials.new(name); m.use_nodes = True; nt = m.node_tree; N_ = nt.nodes; L = nt.links; N_.clear()
    geo = N_.new('ShaderNodeNewGeometry'); info = N_.new('ShaderNodeObjectInfo')
    lw = N_.new('ShaderNodeLayerWeight'); lw.inputs[0].default_value = .5
    def math_(op, a, b):
        n = N_.new('ShaderNodeMath'); n.operation = op
        for i, v in enumerate((a, b)):
            if hasattr(v, "node"): L.new(v, n.inputs[i])
            else: n.inputs[i].default_value = v
        return n.outputs[0]
    soft = math_('POWER', math_('SUBTRACT', 1.0, lw.outputs['Facing']), 1.8)
    nz = N_.new('ShaderNodeTexNoise'); nz.inputs['Scale'].default_value = 3.2; nz.inputs['Detail'].default_value = 4
    L.new(geo.outputs['Position'], nz.inputs['Vector'])
    ragged = math_('MAXIMUM', math_('MULTIPLY', math_('SUBTRACT', nz.outputs['Fac'], .36), 4.0), 0.0)
    a = math_('MINIMUM', math_('MULTIPLY', math_('MULTIPLY', soft, ragged), info.outputs['Alpha']), 1.0)
    d = N_.new('ShaderNodeEmission'); d.inputs[0].default_value = (*col, 1); d.inputs[1].default_value = 1.0 + glow
    tr = N_.new('ShaderNodeBsdfTransparent'); mix = N_.new('ShaderNodeMixShader')
    L.new(a, mix.inputs[0]); L.new(tr.outputs[0], mix.inputs[1]); L.new(d.outputs[0], mix.inputs[2])
    out = N_.new('ShaderNodeOutputMaterial'); L.new(mix.outputs[0], out.inputs[0]); return m

def mesh(name, fn, mat):
    bm = bmesh.new(); fn(bm); me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    for p in me.polygons: p.use_smooth = True
    me.materials.append(mat); return me
ico = lambda bm: bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1)
def mk(name, me):
    o = O.new(name, me); SC.collection.objects.link(o); o.visible_shadow = False; o.hide_render = True; return o

DUST = mesh("dust", ico, puff_mat("dust", (.36, .28, .18)))
SMOKE = mesh("smoke", ico, puff_mat("smoke", (.42, .41, .39)))
FIREB = mesh("fireb", ico, puff_mat("fire", (1.0, .42, .08), 9))
CLOD = mesh("clod", lambda bm: bmesh.ops.create_icosphere(bm, subdivisions=1, radius=1), emit("clod", (.07, .048, .028), 1))
FLASH = emit("flash", (1.0, .48, .07), 3.2); TRACER = emit("tracer", (1.0, .35, .08), 4)
def flash_mesh(bm):
    for k, (ang, L, r) in enumerate([(0, 1.0, .16)] + [(1.05, .55, .09)] * 6):
        M = Matrix.Rotation(k * math.pi / 3, 4, 'Y') @ Matrix.Rotation(-math.pi / 2 + (ang if k else 0), 4, 'X')
        bmesh.ops.create_cone(bm, cap_ends=False, segments=7, radius1=r, radius2=0, depth=L, matrix=M @ Matrix.Translation((0, 0, L / 2)))
FM = mesh("flashm", flash_mesh, FLASH)
TM = mesh("tracerm", lambda bm: bmesh.ops.create_cone(bm, cap_ends=True, segments=6, radius1=.018, radius2=.006, depth=.9,
          matrix=Matrix.Rotation(-math.pi / 2, 4, 'X')), TRACER)
BR = mesh("brass", lambda bm: bmesh.ops.create_cone(bm, cap_ends=True, segments=8, radius1=.012, radius2=.012, depth=.1), emit("br", (.6, .38, .08), 1))

# ---------------------------------------------------------- particles: (birth, life, pos0, vel, gravity, drag, size0, size1, alpha)
def muzzle(f, name, local_pt):
    pose(f); bpy.context.view_layer.update(); M = O[name].matrix_world
    return M @ Vector(local_pt), (M.to_3x3() @ Vector((0, 1, 0))).normalized()
P = []   # (mesh, birth, life, p0, v, g, drag, s0, s1, alpha)
def rnd(a): return Vector((random.uniform(-a, a), random.uniform(-a, a), random.uniform(-a, a)))
for f in range(1, STOP):
    k = speed(f) / V
    if k < .06: continue
    y = Y0 + DIST[f]
    for x in (-1.13, 1.13):
        if f % 2 == 0:
            P.append((DUST, f, 34, Vector((x, y - 2.8, .2)) + rnd(.15), Vector((x * .25, -.5, .55)) + rnd(.3), 0, 1.4, .18, 1.15 * k + .25, .9 * k))
        for _ in range(int(5 * k)):
            P.append((CLOD, f, 18, Vector((x + random.uniform(-.28, .28), y - 2.75, random.uniform(.15, .75))),
                      Vector((random.uniform(-.6, .6), random.uniform(-2.2, -.4) * k, random.uniform(.8, 2.8) * k)), 9.8, 0, .022, .016, 1))
flashes = []   # (frame, position, direction, scale)
tracers = []
for i, f in enumerate(range(MG0, MG1, 3)):
    p, d = muzzle(f, "M2Browning", (0, 1.34, .345))
    flashes.append((f, p, d, .42));
    if i % 2 == 0: tracers.append((f, p, (d + rnd(.008)).normalized(), 2.4, 1.0))
    P.append((SMOKE, f, 20, p + d * .2, d * 1.6 + Vector((0, 0, .5)) + rnd(.3), 0, 2.5, .08, .38, .45))
    side = d.cross(Vector((0, 0, 1)))
    P.append((BR, f, 22, p - d * 1.25, side * random.uniform(1.2, 1.9) + Vector((0, 0, 1.2)) + rnd(.3), 9.8, 0, 1, 1, 1))
p, d = muzzle(FIRE, "MuzzleBrake", (0, .34, 0))
flashes += [(FIRE, p, d, 1.9), (FIRE + 1, p, d, 1.5)]; tracers.append((FIRE, p, d, 3.6, 1.8))
side = d.cross(Vector((0, 0, 1))).normalized()
for i in range(14):
    P.append((FIREB, FIRE, random.randint(3, 6), p + d * random.uniform(0, .9) + rnd(.2), d * random.uniform(3, 9) + rnd(1.5), 0, 6, .2, .6, .9))
for i in range(60):   # gun smoke: forward jet plus the two side blasts of the muzzle brake
    v = d * random.uniform(1, 9) if i % 3 == 0 else side * random.choice((-1, 1)) * random.uniform(1.5, 6.5) + d * random.uniform(-.5, 1.5)
    P.append((SMOKE, FIRE + i % 3, random.randint(34, 56), p + rnd(.15), v + rnd(.8) + Vector((0, 0, .35)), -.15, 3.2, .18, random.uniform(.6, 1.15), .75))
for i in range(46):   # ground kicked up by the blast
    a = random.uniform(0, 2 * math.pi); g = Vector((p.x, p.y - .6, .12))
    P.append((DUST, FIRE + 2, random.randint(30, 52), g + rnd(.3), Vector((math.cos(a) * random.uniform(1, 5), math.sin(a) * random.uniform(1, 5), random.uniform(.1, .7))), 0, 2.4, .25, random.uniform(.6, 1.1), .5))

pool = {}
def take(me, used):
    i = used.get(me.name, 0); used[me.name] = i + 1
    l = pool.setdefault(me.name, [])
    if i >= len(l): l.append(mk(f"{me.name}{i}", me))
    l[i].hide_render = False; return l[i]

# ---------------------------------------------------------- scene
g = bpy.data.meshes.new("ground"); bm = bmesh.new(); bmesh.ops.create_grid(bm, x_segments=2, y_segments=2, size=220); bm.to_mesh(g); bm.free()
gm = bpy.data.materials.new("dirt"); gm.use_nodes = True; nt = gm.node_tree; bsdf = nt.nodes["Principled BSDF"]
geo = nt.nodes.new('ShaderNodeNewGeometry'); nz = nt.nodes.new('ShaderNodeTexNoise'); nz.inputs['Scale'].default_value = .55; nz.inputs['Detail'].default_value = 9
ramp = nt.nodes.new('ShaderNodeValToRGB'); ce = ramp.color_ramp.elements
ce[0].position = .38; ce[0].color = (.085, .058, .032, 1); ce[1].position = .66; ce[1].color = (.24, .18, .10, 1)
nt.links.new(geo.outputs['Position'], nz.inputs['Vector']); nt.links.new(nz.outputs['Fac'], ramp.inputs[0]); nt.links.new(ramp.outputs[0], bsdf.inputs['Base Color'])
bsdf.inputs['Roughness'].default_value = 1; g.materials.append(gm)
ground = O.new("ground", g); SC.collection.objects.link(ground); ground.location.z = -.012
stones = mesh("stone", lambda bm: bmesh.ops.create_icosphere(bm, subdivisions=1, radius=1), gm)
for i in range(900):
    o = O.new(f"st{i}", stones); SC.collection.objects.link(o)
    o.location = (random.uniform(-14, 14), random.uniform(Y0 - 8, 18), -.01); s = random.uniform(.015, .07); o.scale = (s, s * 1.3, s * .6)
def rut(bm):
    for x in (-1.13, 1.13):
        for i in range(int(DIST[-1] / .1524) + 30):
            y = Y0 - 2.6 + i * .1524
            bmesh.ops.create_cube(bm, size=1, matrix=Matrix.Translation((x, y, -.008)) @ Matrix.Diagonal((.56, .075, .006, 1)))
ruts = mesh("ruts", rut, emit("rut", (.05, .033, .018), 1));
rutobj = O.new("ruts", ruts); SC.collection.objects.link(rutobj)
for poly in ruts.polygons: poly.use_smooth = False
# marks only appear once the tank has passed
rm = bpy.data.materials.new("rutm"); rm.use_nodes = True; nt = rm.node_tree; nt.nodes.clear()
geo = nt.nodes.new('ShaderNodeNewGeometry'); sep = nt.nodes.new('ShaderNodeSeparateXYZ'); nt.links.new(geo.outputs['Position'], sep.inputs[0])
cmp_ = nt.nodes.new('ShaderNodeMath'); cmp_.operation = 'LESS_THAN'; nt.links.new(sep.outputs['Y'], cmp_.inputs[0])
em = nt.nodes.new('ShaderNodeEmission'); em.inputs[0].default_value = (.055, .037, .02, 1)
tr = nt.nodes.new('ShaderNodeBsdfTransparent'); mx = nt.nodes.new('ShaderNodeMixShader')
nt.links.new(cmp_.outputs[0], mx.inputs[0]); nt.links.new(tr.outputs[0], mx.inputs[1]); nt.links.new(em.outputs[0], mx.inputs[2])
out = nt.nodes.new('ShaderNodeOutputMaterial'); nt.links.new(mx.outputs[0], out.inputs[0]); ruts.materials[0] = rm

SC.world.use_nodes = True
bg = SC.world.node_tree.nodes["Background"]; bg.inputs[0].default_value = (.50, .60, .74, 1); bg.inputs[1].default_value = .85
sun = O.new("sun", bpy.data.lights.new("sun", 'SUN')); SC.collection.objects.link(sun)
sun.data.energy = 3.6; sun.data.angle = .03; sun.rotation_euler = (math.radians(50), 0, math.radians(120))
lamp = O.new("fl", bpy.data.lights.new("fl", 'POINT')); SC.collection.objects.link(lamp); lamp.data.color = (1, .6, .25)
cam = O.new("cam", bpy.data.cameras.new("cam")); SC.collection.objects.link(cam); SC.camera = cam
SC.render.engine = 'CYCLES'; SC.cycles.samples = 4; SC.cycles.adaptive_threshold = .05; SC.cycles.denoising_prefilter = 'FAST'
SC.cycles.denoising_quality = 'FAST'; SC.cycles.diffuse_bounces = 1; SC.cycles.glossy_bounces = 1; SC.cycles.use_denoising = True
SC.cycles.max_bounces = 2; SC.cycles.transparent_max_bounces = 32; SC.render.use_persistent_data = True
SC.render.resolution_x, SC.render.resolution_y = 1920, 1080
SC.view_settings.view_transform = 'Standard'

def camera(f):
    y = Y0 + dist(f)
    if f < CUT:   # tracking shot
        pos = Vector((10.5 - 1.5 * f / CUT, y + 6.5 - 7.0 * f / CUT, 2.6)); tgt = Vector((0, y - .4, 1.35)); lens = 46
    else:
        u = smooth(CUT, END, f)
        pos = Vector((13.5 - 1.0 * u, -2.5 + 1.5 * u, 3.3)); tgt = Vector((0, 1.9, 1.7)); lens = 40
    shake = .10 * ring((f - FIRE) / FPS, 9, 7)
    cam.location = pos + Vector((0, 0, shake)); cam.data.lens = lens
    cam.rotation_euler = (tgt - pos).to_track_quat('-Z', 'Y').to_euler()

for i in (ONLY or range(1, END * 5 // 4 + 1)):
    path_out = f"{OUT}/f{i:04d}.png"
    if os.path.exists(path_out): continue
    f = 1 + (i - 1) * .8
    pose(f); camera(f)
    used = {}
    for l in pool.values():
        for o in l: o.hide_render = True
    for me, b, life, p0, v, grav, drag, s0, s1, al in P:
        t = (f - b) / FPS; u = (f - b) / life
        if t < 0 or u >= 1: continue
        o = take(me, used)
        k = (1 - math.exp(-drag * t)) / drag if drag else t
        pos = p0 + v * k + Vector((0, 0, -.5 * grav * t * t))
        if pos.z < .02: pos.z = .02
        o.location = pos; s = s0 + (s1 - s0) * math.sqrt(u); o.scale = (s, s, s); o.color = (1, 1, 1, al * (1 - u) ** .8 * min(1, t * 12 + .5))
        if me is BR: o.rotation_euler = (t * 14, t * 9, 0)
    lamp.data.energy = 0
    for ff, p, d, s in flashes:
        if ff <= f < ff + 1:
            o = take(FM, used); o.location = p; o.scale = (s, s, s); o.rotation_euler = d.to_track_quat('Y', 'Z').to_euler()
            lamp.location = p + d * .3 + Vector((0, 0, .2)); lamp.data.energy = 120 * s * s + 30
    for ff, p, d, step, size in tracers:
        k = f - ff
        if 0 <= k < 8:
            o = take(TM, used); o.location = p + d * (step * k + .8); o.scale = (size, size, size); o.rotation_euler = d.to_track_quat('Y', 'Z').to_euler()
    SC.render.filepath = path_out
    bpy.ops.render.render(write_still=True)
    print("FRAME", i, flush=True)
