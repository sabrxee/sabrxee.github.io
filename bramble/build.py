"""Bramble, an original clockwork workshop bear. Run: python build.py [outdir] [samples]"""
import bpy, bmesh, math, random, sys, os
from mathutils import Vector
random.seed(7)
OUT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else ".")
SPP = int(sys.argv[2]) if len(sys.argv) > 2 else 64
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene

def mat(name, col, rough=.5, metal=0.0, noise=0.0, scale=8, bump=0.0, coat=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    b = N["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*col, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Coat Weight"].default_value = coat
    if noise or bump:
        tc = N.new("ShaderNodeTexCoord"); t = N.new("ShaderNodeTexNoise")
        t.inputs["Scale"].default_value = scale; t.inputs["Detail"].default_value = 8
        L.new(tc.outputs["Object"], t.inputs["Vector"])
        if noise:
            r = N.new("ShaderNodeValToRGB"); e = r.color_ramp.elements
            e[0].position, e[1].position = .35, .68
            e[0].color = (*[c*(1-noise) for c in col], 1); e[1].color = (*[min(1, c*(1+noise)) for c in col], 1)
            L.new(t.outputs["Fac"], r.inputs["Fac"]); L.new(r.outputs["Color"], b.inputs["Base Color"])
        if bump:
            bp = N.new("ShaderNodeBump"); bp.inputs["Strength"].default_value = bump
            bp.inputs["Distance"].default_value = .03
            L.new(t.outputs["Fac"], bp.inputs["Height"]); L.new(bp.outputs["Normal"], b.inputs["Normal"])
    return m

FUR   = mat("FurBrown", (.18,.055,.007), .85, noise=.5, scale=2.5, bump=.4)
FUR2  = mat("FurMid",   (.20,.064,.008), .85, noise=.4, scale=3, bump=.4)
FURD  = mat("FurDark",  (.045,.012,.003), .85, noise=.4, scale=3, bump=.4)
BRASS = mat("Silver", (.45,.46,.48), .28, 1, noise=.25, scale=6, bump=.08)
STEEL = mat("Gunmetal", (.10,.10,.11), .34, 1, noise=.3, scale=9, bump=.1)
COPPER= mat("DarkSteel", (.18,.18,.2), .3, 1)
TOOTH = mat("Ivory", (.72,.67,.54), .3, noise=.1, scale=5, bump=.05, coat=.3)
NOSE  = mat("Nose", (.012,.01,.01), .22, coat=.6, bump=.15, scale=40)
EYEW  = mat("Sclera", (.8,.78,.70), .08, coat=1)
IRIS  = mat("Red", (.55,.008,.004), .15, noise=.45, scale=30, coat=1)
PUPIL = mat("Pupil", (.001,.001,.001), .05, coat=1)
WIRE_A= mat("WireTeal", (.35,.008,.006), .35, coat=.5)
WIRE_B= mat("WireOchre", (.55,.28,.01), .35, coat=.5)

def obj(name, verts, faces, m, sub=0, smooth=True):
    me = bpy.data.meshes.new(name); me.from_pydata([tuple(v) for v in verts], [], faces)
    bm = bmesh.new(); bm.from_mesh(me); bmesh.ops.recalc_face_normals(bm, faces=bm.faces); bm.to_mesh(me); bm.free()
    for p in me.polygons: p.use_smooth = smooth
    me.materials.append(m)
    o = bpy.data.objects.new(name, me); S.collection.objects.link(o)
    if sub:
        s = o.modifiers.new("sub", "SUBSURF"); s.levels = s.render_levels = sub
    return o

def loft(name, rings, m, sub=2, caps=True, loop=False):
    n = len(rings[0]); V = [v for r in rings for v in r]; F = []
    K = len(rings)
    for i in range(K if loop else K-1):
        j = (i+1) % K
        for a in range(n):
            b = (a+1) % n
            F.append((i*n+a, i*n+b, j*n+b, j*n+a))
    if caps and not loop:
        for i in (0, K-1):
            c = len(V); V.append(sum(rings[i], Vector())/n)
            for a in range(n): F.append((i*n+a, i*n+(a+1)%n, c))
    return obj(name, V, F, m, sub)

def se(v, p): return math.copysign(abs(v)**p, v)

def shell(name, sections, m, n=32, sub=2):
    """sections: (z, half_width, half_depth, y_centre, squareness)"""
    R = [[Vector((w*se(math.cos(t),e), y+d*se(math.sin(t),e), z)) for t in [2*math.pi*a/n for a in range(n)]]
         for z,w,d,y,e in sections]
    return loft(name, R, m, sub)

def tube(name, pts, r, m, n=12, caps=True, loop=False):
    pts = [Vector(p) for p in pts]; K = len(pts); R = []; u = None
    for i,p in enumerate(pts):
        t = (pts[(i+1)%K if loop else min(i+1,K-1)] - pts[(i-1)%K if loop else max(i-1,0)]).normalized()
        u = t.orthogonal().normalized() if u is None else (u - t*u.dot(t)).normalized()
        w = t.cross(u); rr = r(i/(K-1)) if callable(r) else r
        R.append([p + (u*math.cos(2*math.pi*a/n) + w*math.sin(2*math.pi*a/n))*rr for a in range(n)])
    return loft(name, R, m, 0, caps, loop)

def rod(name, a, b, r, m, n=20):
    """machined rod with chamfered ends"""
    a, b = Vector(a), Vector(b); d = (b-a).normalized(); c = min(r*.35, .03); u = d.orthogonal().normalized(); w = d.cross(u)
    R = [[p + (u*math.cos(2*math.pi*i/n)+w*math.sin(2*math.pi*i/n))*q for i in range(n)]
         for p,q in ((a,r-c),(a+d*c,r),(b-d*c,r),(b,r-c))]
    o = loft(name, R, m, 0)
    o.data.set_sharp_from_angle(angle=.6); return o

def spring(name, a, b, R, r, turns, m):
    a, b = Vector(a), Vector(b); d = b-a; u = d.orthogonal().normalized(); w = d.normalized().cross(u); N = int(turns*20)
    return tube(name, [a + d*(i/N) + (u*math.cos(2*math.pi*turns*i/N)+w*math.sin(2*math.pi*turns*i/N))*R for i in range(N+1)], r, m, 8)

def bez(p, n=30):
    p = [Vector(v) for v in p]
    def f(t):
        q = p
        while len(q) > 1: q = [x.lerp(y,t) for x,y in zip(q,q[1:])]
        return q[0]
    return [f(i/n) for i in range(n+1)]

def ball(name, c, sc, m, seg=40):
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg//2, radius=1)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    for p in me.polygons: p.use_smooth = True
    me.materials.append(m); o = bpy.data.objects.new(name, me); S.collection.objects.link(o)
    o.location = c; o.scale = sc; return o

# camera looks along +Y; front of the bear is -Y
fur = []
# skull: wide cheeks, narrow domed crown
head = shell("Head", [(.22,1.52,.82,.12,.55),(.36,1.68,.96,.11,.55),(.66,1.64,1.00,.10,.65),(.98,1.38,.98,.12,.8),
    (1.3,1.31,.98,.11,.8),(1.66,1.39,1.02,.08,.72),(2.02,1.25,.92,.14,.72),(2.30,.98,.72,.17,.75),(2.42,.55,.42,.18,.85)], FUR); fur.append((head, 9000))
# cheek pads
for s in (-1,1):
    ck = shell("Cheek", [(.24,.32,.30,-.42,.7),(.36,.45,.42,-.43,.7),(.66,.45,.42,-.41,.85),(.88,.32,.29,-.36,.95),(.96,.1,.12,-.3,1)], FUR); ck.location.x = s*1.16; fur.append((ck, 700))
# eye sockets
cut = []
for s in (-1,1):
    c = ball("cut", (s*.56,-.86,1.38), (.39,.45,.39), STEEL); cut.append(c)
for c in cut:
    md = head.modifiers.new("socket", "BOOLEAN"); md.object = c; md.operation = "DIFFERENCE"; md.solver = "EXACT"
    md.material_mode = "TRANSFER"; c.hide_render = c.hide_viewport = True

muz = shell("Muzzle", [(.25,1.04,.46,-.78,.45),(.38,1.14,.58,-.80,.48),(.70,1.10,.60,-.77,.55),(.90,.90,.52,-.72,.7),(1.02,.45,.3,-.68,1)], FUR2); fur.append((muz, 2600))
ball("Nose", (0,-1.38,1.04), (.30,.17,.17), NOSE)
tube("Philtrum", [(0,-1.43,.9),(0,-1.40,.65),(0,-1.40,.42)], .018, NOSE)
for s in (-1,1):
    for i,(x,z) in enumerate(((.28,.62),(.46,.68),(.40,.50),(.62,.56))):
        y = -.77-.60*max(0,1-(x/1.10)**2)**.28
        ball("Rivet", (s*x,y-.012,z), (.028,.028,.028), BRASS, 12)
    # eyes
    x = s*.56
    tube("EyeRim", [(x+.31*math.cos(t),-.84,1.38+.33*math.sin(t)) for t in [2*math.pi*i/40 for i in range(40)]], .045, NOSE, loop=True)
    ball("Eye", (x,-.77,1.38), (.27,.27,.27), EYEW)
    ball("Iris", (x,-1.017,1.38), (.125,.03,.125), IRIS)
    ball("Pupil", (x,-1.047,1.38), (.052,.012,.052), PUPIL)
    brow = tube("Brow", bez([(s*.14,-.90,1.68),(s*.57,-1.08,1.98),(s*1.13,-.88,1.84),(s*1.14,-.74,1.05)]), lambda t: .04+.055*math.sin(math.pi*t), FUR); fur.append((brow, 350))
    # ears: rounded-hexagon cups with brass rims on short struts
    cx, cz = s*1.28, 2.50
    def hexr(rad, y, n=48):
        out = []
        for i in range(n):
            t = 2*math.pi*i/n
            k = 1 - .07*(1-math.cos(6*t))/2
            out.append(Vector((cx+.9*rad*k*math.cos(t), y, cz+.9*rad*k*math.sin(t))))
        return out
    ear = loft("Ear", [hexr(.34,.36),hexr(.52,.30),hexr(.56,.12),hexr(.52,-.08),hexr(.40,-.12),hexr(.33,.0),hexr(.2,.04)], FUR, 1); fur.append((ear, 1700))
    pad = loft("EarPad", [hexr(.30,.03),hexr(.27,-.03),hexr(.12,-.06)], FURD, 1); fur.append((pad, 500))
    rod("EarStrut", (s*.84,.22,2.02), (s*1.04,.2,2.24), .09, STEEL)
    rod("EarCollar", (s*.90,.214,2.09), (s*.97,.207,2.16), .125, BRASS)

# teeth: bevelled tapered blocks
def tooth(p, w, h, d, up, yaw=0):
    s = -1 if up else 1
    R = []
    for z,k in ((0,.9),(h*.2,1),(h*.8,.93),(h,.72)):
        R.append([Vector((w/2*k*se(math.cos(t),.35), d/2*k*se(math.sin(t),.35), s*z)) for t in [2*math.pi*a/16 for a in range(16)]])
    o = loft("Tooth", R, TOOTH, 1)
    o.location = p; o.rotation_euler = (0, random.uniform(-.04,.04), yaw); return o
def arc(ax, ay, y0, z, t): return Vector((ax*math.sin(t), y0-ay*math.cos(t), z + 0))

for i in range(17):     # upper outer rim
    t = -1.45 + 2.9*i/16
    tooth(arc(1.34,1.06,-.12,.27,t), .185, .22+random.uniform(-.02,.03), .11, True, t*.8)
tube("UpperGum", [arc(1.34,1.04,-.11,.3,-1.55+3.1*i/60) for i in range(61)], .065, STEEL)

# lower jaw: deep horseshoe trough
def jz(t): return -1.62 + .78*abs(t/1.55)**2.2
def prof(t, n=20):
    c = arc(1.27,1.04,-.15,jz(t)-.24,t); o = Vector((math.sin(t)/1.27, -math.cos(t)/1.04, 0)).normalized()
    return [c + o*.19*se(math.cos(a),.75) + Vector((0,0,.27*se(math.sin(a),.75))) for a in [2*math.pi*k/n for k in range(n)]]
jaw = loft("LowerJaw", [prof(-1.6+3.2*i/36) for i in range(37)], FUR, 2); fur.append((jaw, 5000))
tube("LowerGum", [arc(1.27,1.04,-.15,jz(t)+.02,t) for t in [-1.55+3.1*i/60 for i in range(61)]], .075, STEEL)
for i in range(17):
    t = -1.45 + 2.9*i/16
    tooth(arc(1.27,1.05,-.15,jz(t)+.03,t), .175, .22+random.uniform(-.02,.04), .11, False, t*.8)

# side support rods (telescoping) and hinges
for s in (-1,1):
    for k,(t,r) in enumerate(((1.25,.06),)):
        a = arc(1.27,1.0,-.12,.27,s*t); b = arc(1.24,1.0,-.14,jz(s*t),s*t); m1 = a.lerp(b,.55)
        rod("RodUp", a, m1, r*.8, BRASS); rod("Sleeve", m1, b, r*1.35, STEEL)
        rod("Collar", m1+Vector((0,0,.03)), m1-Vector((0,0,.05)), r*1.75, BRASS)
        rod("Foot", b+Vector((0,0,.09)), b-Vector((0,0,.04)), r*1.9, BRASS)
    rod("HingePin", (s*1.18,.12,-.05), (s*1.55,.12,-.05), .2, STEEL)
    rod("HingeCap", (s*1.53,.12,-.05), (s*1.6,.12,-.05), .12, BRASS)
    tube("HingeArm", bez([(s*1.36,.12,-.05),(s*1.42,.2,-.6),(s*1.22,-.05,-1.0)]), .085, STEEL)

# internal dark throat, neck column and frame
shell("Throat", [(-1.9,.85,.30,.72,.5),(-1.0,.92,.34,.74,.5),(.0,1.0,.36,.72,.5),(.35,1.05,.4,.6,.6)], STEEL)
for i in range(9):
    z = -1.6+i*.22
    rod("Vertebra", (0,.25,z), (0,.25,z+.13), .24 if i%2 else .32, STEEL, 28)
rod("Spine", (0,.25,-1.9), (0,.25,.35), .13, BRASS)
for s in (-1,1):
    tube("FrameSide", [(s*.66,-.55,.25),(s*.70,-.62,-.05),(s*.68,-.64,-1.1),(s*.6,-.55,-1.32)], .075, STEEL)
    for z in (.05,-.55,-1.15):
        rod("Boss", (s*.69,-.76,z), (s*.69,-.55,z), .11, STEEL)
rod("Crossbar", (-.82,-.70,-.55), (.82,-.70,-.55), .075, STEEL)

# exposed cog
def cog(c, R, teeth, m):
    n = teeth*4
    ring = lambda k,y: [Vector((c[0]+R*k*(1 if (i%4)<2 else .82)*math.cos(2*math.pi*i/n), y, c[2]+R*k*(1 if (i%4)<2 else .82)*math.sin(2*math.pi*i/n))) for i in range(n)]
    o = loft("Cog", [ring(.55,c[1]-.04),ring(1,c[1]-.035),ring(1,c[1]+.035),ring(.55,c[1]+.04)], m, 0)
    rod("Axle", (c[0],c[1]-.08,c[2]), (c[0],c[1]+.05,c[2]), R*.22, STEEL)

# inner jaws with teeth rows
for name,z,up,half,y0 in (("InnerUp",.02,True,.60,-.58),("InnerLow",-1.17,False,.56,-.60)):
    zz = z+.09 if up else z-.09
    pts = lambda: [(math.sin(t)*half/math.sin(1.2), y0-.22*math.cos(t)+.06, zz) for t in [-1.2+2.4*i/30 for i in range(31)]]
    tube(name, pts(), .105, STEEL, 16)
    for i in range(9):
        t = -1.05+2.1*i/8
        tooth((math.sin(t)*half/math.sin(1.2), y0-.22*math.cos(t)-.0, z+.01 if up else z-.01), .11, .19+random.uniform(-.025,.02), .07, up, t*.5)
for s in (-1,1):
    rod("InnerStrut", (s*.55,-.5,.1), (s*.55,-.4,.45), .05, BRASS)

# wires
for i,(x0,x1,m) in enumerate(((-.42,-.3,WIRE_A),(.42,.3,WIRE_A))):
    tube("Wire%d"%i, bez([(x0,.05,.35),(x0*1.7,-.55,-.25),(x1*.3,-.05,-.85),(x1,.1,-1.55)], 40), .017, m, 8)

# neck collar, chest and shoulders
collar = shell("NeckRim", [(-2.12,1.25,.8,.3,.8),(-1.98,1.34,.88,.28,.85),(-1.82,1.14,.72,.3,.85)], FUR); fur.append((collar, 2000))
chest = shell("Chest", [(-4.4,1.7,.95,.3,.75),(-3.2,1.85,1.05,.3,.75),(-2.5,1.6,.98,.32,.8),(-2.05,1.1,.75,.32,.9),(-1.95,.6,.45,.32,1)], FUR); fur.append((chest, 7000))
for s in (-1,1):
    sh = loft("Shoulder", [[Vector((s*(2.45+r*math.cos(t)), .3+r*.92*math.sin(t), z+s*0)) for t in [s*2*math.pi*a/24 for a in range(24)]]
        for z,r in ((-4.1,.45),(-3.6,.78),(-2.9,.82),(-2.35,.66),(-2.08,.3))], FUR, 2); fur.append((sh, 4000))
    tube("JointRing", [(s*1.78,.3+.55*math.cos(t),-2.9+.55*math.sin(t)) for t in [2*math.pi*i/40 for i in range(40)]], .1, STEEL, loop=True)
    for k in range(5):
        ball("ShRivet", (s*(1.9),-.42+k*.01,-2.55-k*.18), (.05,.05,.05), BRASS, 12)

# fur
def hairmat(n, col):
    m = bpy.data.materials.new(n); m.use_nodes = True
    N, L = m.node_tree.nodes, m.node_tree.links
    N.remove(N["Principled BSDF"])
    h = N.new("ShaderNodeBsdfHairPrincipled"); h.parametrization = "COLOR"
    h.inputs["Color"].default_value = (*col,1); h.inputs["Roughness"].default_value = .45
    h.inputs["Random Roughness"].default_value = .3
    L.new(h.outputs[0], N["Material Output"].inputs["Surface"]); return m
HAIR = {FURD: hairmat("HairDark", (.12,.037,.006)), FUR: hairmat("HairBrown", (.36,.112,.017)), FUR2: hairmat("HairMid", (.40,.13,.020))}
for o,count in fur:
    o.data.materials.append(HAIR[o.data.materials[0]])
    slot = len(o.data.materials)
    bpy.context.view_layer.objects.active = o
    o.modifiers.new("fur", "PARTICLE_SYSTEM")
    ps = o.particle_systems[-1]; p = ps.settings
    p.type = "HAIR"; p.count = count; p.hair_length = .055; p.material = slot
    p.child_type = "INTERPOLATED"; p.rendered_child_count = 14; p.child_percent = 3
    p.roughness_endpoint = .025; p.roughness_2 = .03; p.clump_factor = .25
    p.root_radius = 1; p.tip_radius = .1; p.radius_scale = .0055
    p.use_modifier_stack = True
    ps.seed = random.randrange(999)

# studio
w = S.world = bpy.data.worlds.new("w"); w.use_nodes = True
N, L = w.node_tree.nodes, w.node_tree.links
bg = N["Background"]; tc = N.new("ShaderNodeTexCoord"); sep = N.new("ShaderNodeSeparateXYZ"); r = N.new("ShaderNodeValToRGB")
L.new(tc.outputs["Window"], sep.inputs[0]); L.new(sep.outputs["Y"], r.inputs["Fac"])
r.color_ramp.elements[0].color = (.04,.042,.046,1); r.color_ramp.elements[1].color = (.07,.074,.08,1)
L.new(r.outputs["Color"], bg.inputs["Color"])
def light(p, e, size, col=(1,1,1)):
    l = bpy.data.lights.new("l","AREA"); l.energy = e; l.size = size; l.color = col
    o = bpy.data.objects.new("l", l); S.collection.objects.link(o); o.location = p
    o.rotation_euler = (-Vector(p)).to_track_quat("-Z","Y").to_euler()
light((-5,-7,5), 800, 4, (1,.95,.9)); light((6,-6,1), 260, 5, (.85,.9,1)); light((3,4,5), 450, 2); light((-5,3,1), 200, 2); light((0,-9,3), 130, 6); light((0,-8,-1), 90, 5)
cam = bpy.data.cameras.new("c"); cam.lens = 130
c = bpy.data.objects.new("Camera", cam); S.collection.objects.link(c); S.camera = c
c.location = (0,-25,.15); c.rotation_euler = (math.pi/2,0,0)
cam.sensor_width = 36; cam.lens = 25*36/6.5
S.render.engine = "CYCLES"; S.cycles.samples = SPP; S.cycles.use_denoising = True
S.render.resolution_x = S.render.resolution_y = 1080
S.view_settings.view_transform = "AgX"; S.view_settings.look = "AgX - Medium High Contrast"
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT,"bramble.blend"), compress=True)
S.render.filepath = os.path.join(OUT,"bramble.png")
if "PREVIEW" in os.environ: S.render.resolution_percentage = 60
bpy.ops.render.render(write_still=True)
