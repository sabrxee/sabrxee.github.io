"""Procedural M4A3(76)W HVSS Sherman + 76 mm M62 round for Roblox.

Run:  python3 build.py [--render] [--export]      (needs `pip install bpy`)
Blender units are metres, Z up, tank faces +Y, +X is the vehicle's right.
Exports are scaled to studs (1 stud = 0.28 m).
"""
import bpy, bmesh, math, sys, os, json
from mathutils import Vector, Matrix

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")
STUD = 0.28
ARGS = sys.argv[1:]

bpy.ops.wm.read_factory_settings(use_empty=True)
SC = bpy.context.scene
PARTS = {}            # name -> (object, group, parent)

# ---------------------------------------------------------------- helpers
def obj_from_bm(name, bm, group, parent=None, pivot=(0, 0, 0), bevel=0.0, smooth=35):
    """bm is authored in world space; the object origin is moved to `pivot`."""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.transform(Matrix.Translation(-Vector(pivot)))
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me); SC.collection.objects.link(ob)
    ob.location = pivot
    PARTS[name] = (ob, group, parent)
    ob["bevel"] = bevel; ob["smooth"] = smooth
    return ob

def box(bm, c, s, rot=None):
    m = Matrix.Translation(c) @ (rot or Matrix()) @ Matrix.Diagonal((*s, 1))
    return bmesh.ops.create_cube(bm, size=1, matrix=m)["verts"]

def cyl(bm, a, b, r, r2=None, seg=16, caps=True):
    a, b = Vector(a), Vector(b); d = b - a
    m = Matrix.Translation((a + b) / 2) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
    return bmesh.ops.create_cone(bm, cap_ends=caps, segments=seg, radius1=r,
                                 radius2=r if r2 is None else r2, depth=d.length, matrix=m)["verts"]

def prism_x(bm, pts_yz, x0, x1):
    """extrude a side profile (y,z) between x0 and x1"""
    a = [bm.verts.new((x0, y, z)) for y, z in pts_yz]
    b = [bm.verts.new((x1, y, z)) for y, z in pts_yz]
    bm.faces.new(a); bm.faces.new(b[::-1])
    for i in range(len(a)):
        j = (i + 1) % len(a); bm.faces.new((a[i], b[i], b[j], a[j]))

def loft(bm, rings, cap0=True, cap1=True):
    R = [[bm.verts.new(p) for p in r] for r in rings]
    n = len(R[0])
    for a, b in zip(R, R[1:]):
        for i in range(n):
            j = (i + 1) % n; bm.faces.new((a[i], a[j], b[j], b[i]))
    if cap0: bm.faces.new(R[0][::-1])
    if cap1: bm.faces.new(R[-1])

def lathe(bm, profile, origin=(0, 0, 0), axis=(0, 0, 1), seg=24):
    """profile = [(radius, height)], revolved round `axis` from `origin`"""
    q = Vector(axis).to_track_quat('Z', 'Y'); o = Vector(origin)
    rings = [[o + q @ Vector((max(r, 1e-4) * math.cos(t), max(r, 1e-4) * math.sin(t), h))
              for t in (2 * math.pi * i / seg for i in range(seg))] for r, h in profile]
    loft(bm, rings)

def tube(bm, pts, r, seg=6):
    """swept rod along a polyline: grab handles, guards, weld beads, cables"""
    pts = [Vector(p) for p in pts]; rings = []
    for i, p in enumerate(pts):
        d = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        q = d.to_track_quat('Z', 'Y')
        rings.append([p + q @ Vector((r * math.cos(t), r * math.sin(t), 0))
                      for t in (2 * math.pi * k / seg for k in range(seg))])
    loft(bm, rings)

def bolts(bm, pts, normal, r=0.018, h=0.014):
    n = Vector(normal).normalized()
    for p in pts: cyl(bm, p, Vector(p) + n * h, r, seg=6)

def bolt_circle(bm, c, axis, R, n, r=0.015):
    q = Vector(axis).to_track_quat('Z', 'Y')
    bolts(bm, [Vector(c) + q @ Vector((R * math.cos(2 * math.pi * i / n),
          R * math.sin(2 * math.pi * i / n), 0)) for i in range(n)], axis, r)

def boolean(ob, cutter_bm):
    me = bpy.data.meshes.new("cut"); cutter_bm.to_mesh(me); cutter_bm.free()
    c = bpy.data.objects.new("cut", me); SC.collection.objects.link(c)
    m = ob.modifiers.new("b", 'BOOLEAN'); m.object = c; m.operation = 'DIFFERENCE'; m.solver = 'EXACT'
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.data.objects.remove(c)

# ---------------------------------------------------------------- HULL
def build_hull():
    bm = bmesh.new()
    # lower hull tub (between the tracks) with rounded transmission nose
    prism_x(bm, [(-2.75, .45), (2.55, .45), (2.85, .53), (3.02, .70), (3.09, .92), (3.05, 1.12),
                 (-3.05, 1.12), (-2.98, .70)], -.80, .80)
    # upper hull: welded glacis, sponsons, sloped rear
    prism_x(bm, [(-3.04, 1.12), (3.05, 1.12), (2.10, 1.96), (-2.93, 1.96)], -1.31, 1.31)
    # turret ring collar
    lathe(bm, [(.93, 0), (.93, .045), (.89, .05)], (0, .35, 1.955), seg=40)
    hull = obj_from_bm("Hull", bm, "hull", bevel=.012)

    a = bmesh.new()   # final-drive housings, idler spindles, return-roller brackets
    for s in (-1, 1):
        for (y, z), rad, reach in [((SPR[0], SPR[1]), .13, XT - .16), ((IDL[0], IDL[1]), .085, XT - .05)] + \
                                  [((y, z), .045, XT - .17) for y, z, _ in ROLL]:
            cyl(a, (s * .78, y, z), (s * reach, y, z), rad, seg=14)
            cyl(a, (s * .78, y, z), (s * .83, y, z), rad * 1.45, seg=14)
        for y in BOGIE_Y:                                   # bogie mounting pads
            box(a, (s * .815, y, .66), (.06, .50, .34))
    obj_from_bm("Axles", a, "hull", "Hull", bevel=.006)

    d = bmesh.new()
    # bolted three-piece transmission cover flange + bolts
    for z, y in ((.80, 3.075), (1.07, 3.072)):
        tube(d, [(-.78, y, z), (.78, y, z)], .028)
        bolts(d, [(x * .09, y + .02, z) for x in range(-8, 9)], (0, 1, .15))
    # towing lugs and shackles, front and rear
    for y, s in ((3.02, 1), (-3.02, -1)):
        for x in (-.55, .55):
            box(d, (x, y + .06 * s, .80), (.17, .14, .16))
            tube(d, [(x - .07, y + .12 * s, .80), (x - .07, y + .20 * s, .76), (x, y + .23 * s, .74),
                     (x + .07, y + .20 * s, .76), (x + .07, y + .12 * s, .80)], .022)
    # glacis weld beads
    gn = Vector((0, .84, .95)).normalized()
    for x in (-1.30, 1.30):
        tube(d, [(x, 3.05, 1.13), (x, 2.10, 1.962)], .016)
    tube(d, [(-1.3, 2.10, 1.962), (1.3, 2.10, 1.962)], .016)
    tube(d, [(-1.3, 3.052, 1.125), (1.3, 3.052, 1.125)], .018)
    # hull side welds and lifting eyes
    for x in (-1.312, 1.312):
        tube(d, [(x, -3.0, 1.42), (x, 2.65, 1.42)], .009)
    for x, y in ((-1.18, 2.0), (1.18, 2.0), (-1.18, -2.75), (1.18, -2.75)):
        tube(d, [(x, y - .08, 1.95), (x, y - .06, 2.04), (x, y + .06, 2.04), (x, y + .08, 1.95)], .02)
    # driver / assistant hood mounds behind the hatches
    for x in (-.62, .62):
        prism_x(d, [(1.28, 1.955), (1.62, 1.955), (1.55, 2.0), (1.35, 2.0)], x - .2, x + .2)
    # headlights with brush guards
    for x in (-1.08, 1.08):
        c = Vector((x, 2.43, 1.78))
        cyl(d, c + Vector((0, -.02, -.12)), c, .02)
        for dx in (-.13, 0, .13):
            tube(d, [(x + dx, 2.30, 1.79), (x + dx, 2.42, 1.93 - abs(dx) * .35),
                     (x + dx, 2.54, 1.88 - abs(dx) * .35), (x + dx, 2.62, 1.50)], .012)
        tube(d, [(x - .13, 2.54, 1.835), (x, 2.54, 1.88), (x + .13, 2.54, 1.835)], .012)
    # sponson stiffener brackets, spare grouser boxes, weld along the fender line
    for sx in (-1, 1):
        for i in range(8):
            y = -2.45 + i * .62
            tube(d, [(sx * 1.305, y - .05, 1.40), (sx * 1.44, y + .08, 1.18)], .016)
            tube(d, [(sx * 1.305, y - .05, 1.40), (sx * 1.315, y - .05, 1.17)], .012)
        for y in (-1.95, -1.25, -.90):
            box(d, (sx * 1.355, y, 1.47), (.09, .28, .13))
            box(d, (sx * 1.405, y - .06, 1.47), (.02, .05, .15)); box(d, (sx * 1.405, y + .06, 1.47), (.02, .05, .15))
        tube(d, [(sx * 1.313, -3.0, 1.18), (sx * 1.313, 2.95, 1.18)], .012)
    # exhaust deflector under the rear doors
    for i in range(5):
        box(d, (0, -3.08 - i * .012, .99 - i * .055), (1.15, .09, .018), Matrix.Rotation(.55, 4, 'X'))
    # horn (on a stalk)
    cyl(d, (-.86, 2.50, 1.66), (-.86, 2.36, 1.66), .022, seg=8)
    lathe(d, [(.03, 0), (.04, .06), (.07, .09)], (-.86, 2.5, 1.66), (0, 1, 0), 12)
    # fuel / water filler caps
    for x, y in ((-.95, -1.0), (.95, -1.0), (-1.05, -1.35), (1.05, -1.35)):
        lathe(d, [(.09, 0), (.09, .025), (.07, .045), (.03, .05)], (x, y, 1.96), seg=14)
        bolt_circle(d, (x, y, 1.985), (0, 0, 1), .078, 6, .009)
    # sand-shield bolting strip and fenders (front mudguards + rear)
    for s in (-1, 1):
        x0, x1 = sorted((s * 1.30, s * 1.50))
        prism_x(d, [(2.62, 1.45), (3.05, 1.20), (3.22, 1.02), (3.24, 1.035), (3.06, 1.235), (2.62, 1.485)],
                s * .82 if s > 0 else -1.50, 1.50 if s > 0 else -.82)
        prism_x(d, [(-3.22, .98), (-3.02, 1.17), (-2.6, 1.20), (-2.6, 1.23), (-3.04, 1.20), (-3.25, .99)],
                s * .82 if s > 0 else -1.50, 1.50 if s > 0 else -.82)
        box(d, (s * 1.405, -.05, 1.155), (.19, 5.3, .025))
        for i in range(-10, 11):
            bolts(d, [(s * 1.47, i * .26 - .05, 1.168)], (0, 0, 1), .012)
    obj_from_bm("HullDetails", d, "hull", "Hull", bevel=0)

    t = bmesh.new()   # pioneer tools + tow cable + stowage on rear deck
    def tool(x, y, L, head):
        cyl(t, (x, y, 1.99), (x, y + L, 1.99), .022, seg=8)
        box(t, (x, y + L, 1.99), head)
        for k in (.2, .75): box(t, (x, y + L * k, 1.985), (.09, .04, .06))
    tool(-1.20, -2.45, .85, (.16, .22, .025))   # shovel
    tool(-1.02, -2.55, .95, (.30, .06, .06))    # mattock
    tool(1.20, -2.50, .90, (.14, .18, .08))     # axe
    tool(1.02, -2.40, .75, (.20, .10, .09))     # sledge
    cable = []
    for i in range(41):
        u = i / 40; cable.append((-1.0 + 2.0 * u, -3.075 - .03 * math.sin(u * math.pi), 1.62 - .22 * math.sin(u * math.pi)))
    tube(t, cable, .022, 8)
    for x in (-1.0, 1.0): lathe(t, [(.06, 0), (.06, .06), (.03, .07)], (x, -3.03, 1.62), (0, -1, 0), 10)
    # rolled tarp + jerry cans on rear plate
    cyl(t, (-.75, -3.065, 1.82), (.75, -3.065, 1.82), .12, seg=14)
    for x in (-.5, .5):
        lathe(t, [(.128, -.025), (.128, .025)], (x, -3.065, 1.82), (1, 0, 0), 14)
    for x in (.62, .82):
        box(t, (x, -3.10, 1.33), (.17, .15, .38)); box(t, (x, -3.10, 1.54), (.10, .06, .05))
        box(t, (x, -3.18, 1.33), (.11, .012, .26), Matrix.Rotation(.5, 4, 'Y'))
    obj_from_bm("Stowage", t, "hull", "Hull", bevel=.008)

    # engine deck: separate, removable for repair / damage
    e = bmesh.new()
    box(e, (0, -1.78, 1.975), (1.72, 1.15, .035))
    for i in range(11): box(e, (0, -2.27 + i * .098, 2.0), (1.52, .035, .022))
    for x in (-.78, 0, .78): box(e, (x, -1.78, 2.005), (.05, 1.08, .025))
    bolts(e, [(x * .41, y, 1.99) for x in range(-2, 3) for y in (-2.33, -1.23)], (0, 0, 1))
    obj_from_bm("EngineDeck", e, "hull", "Hull", (0, -1.2, 1.975), bevel=.006)

    for s, n in ((-1, "L"), (1, "R")):   # twin rear engine doors, hinged outboard
        r = bmesh.new()
        box(r, (s * .29, -3.02, 1.30), (.56, .035, .62), Matrix.Rotation(math.radians(-6), 4, 'X'))
        cyl(r, (s * .57, -3.06, 1.05), (s * .57, -3.02, 1.55), .022, seg=8)
        tube(r, [(s * .07, -3.04, 1.24), (s * .07, -3.10, 1.27), (s * .07, -3.085, 1.38), (s * .07, -3.03, 1.41)], .012)
        obj_from_bm("RearDoor" + n, r, "hull", "Hull", (s * .57, -3.04, 1.30), bevel=.008)

    for s, n in ((-1, "Driver"), (1, "Assistant")):   # large late-pattern hatches + periscopes
        h = bmesh.new(); x = s * .62; y = 1.93
        lathe(h, [(.29, 0), (.29, .03), (.26, .055), (.12, .065)], (x, y, 1.958), seg=24)
        box(h, (x + s * .27, y - .12, 2.0), (.09, .14, .05))
        tube(h, [(x - .08, y + .15, 2.015), (x - .06, y + .15, 2.055), (x + .06, y + .15, 2.055), (x + .08, y + .15, 2.015)], .011)
        obj_from_bm(n + "Hatch", h, "hull", "Hull", (x + s * .29, y - .12, 1.99), bevel=.006)

    # bow machine gun in ball mount on the glacis
    g = bmesh.new(); c = Vector((.62, 2.62, 1.50))
    lathe(g, [(.19, -.03), (.18, .03), (.14, .07), (.11, .11), (.06, .14)], c, (0, .665, .747), 20)
    bolt_circle(g, c + Vector((0, .665, .747)) * .03, (0, .665, .747), .165, 8)
    cyl(g, c + Vector((0, .05, .08)), c + Vector((0, .42, .10)), .035, seg=10)
    cyl(g, c + Vector((0, .42, .10)), c + Vector((0, .60, .105)), .018, seg=8)
    obj_from_bm("BowMG", g, "hull", "Hull", tuple(c))

def build_small_hardware():
    h = bmesh.new()
    def hinge(x, y, z, axis=(1, 0, 0), L=.10):
        a = Vector(axis) * L / 2; c = Vector((x, y, z))
        cyl(h, c - a, c + a, .018, seg=10)
        for k in (-.5, 0, .5): cyl(h, c + a * (2 * k) * .8 - a * .12, c + a * (2 * k) * .8 + a * .12, .024, seg=10)
    for s in (-1, 1):
        for z in (1.12, 1.48): hinge(s * .575, -3.045, z, (0, 0, 1))
        for y in (-1.55, -2.05): hinge(s * .86, y, 1.985, (0, 1, 0))
        hinge(s * .91, 1.81, 1.985, (0, 1, 0), .13)
        lathe(h, [(.15, 0), (.14, .03), (.09, .045)], (s * .60, 2.99, .93), (s * .1, 1, 0), 20)   # final drive covers
        bolt_circle(h, (s * .603, 3.02, .93), (s * .1, 1, 0), .122, 10, .014)
    lathe(h, [(.15, 0), (.15, .025), (.11, .06), (.04, .07)], (0, 1.72, 1.958), seg=24)        # hull ventilator
    bolt_circle(h, (0, 1.72, 1.983), (0, 0, 1), .132, 8, .009)
    cyl(h, (0, -3.04, .86), (0, -3.17, .86), .06, seg=12)                                       # towing pintle
    tube(h, [(0, -3.17, .86), (0, -3.23, .84), (0, -3.24, .91), (0, -3.19, .93)], .022, 8)
    for i in range(-13, 14): bolts(h, [(i * .097, -2.90, 1.958)], (0, 0, 1), .011)         # rear deck edge
    obj_from_bm("HullHardware", h, "hull", "Hull", bevel=0)

    t = bmesh.new()   # turret: hinges, pistol-port plate, roof bolts
    for x, y, z in ((-.76, -.22, 2.79), (.45, -.47, 2.955)):
        cyl(t, (x, y - .06, z), (x, y + .06, z), .017, seg=10)
    box(t, (-.945, -.24, 2.38), (.050, .24, .28))
    for y in (-.33, -.15): bolts(t, [(-.968, y, 2.28), (-.968, y, 2.48)], (-1, 0, 0), .012)
    bolt_circle(t, (.02, -.30, 2.775), (0, 0, 1), .095, 8, .008)
    obj_from_bm("TurretHardware", t, "turret", "Turret", tuple(TC), bevel=.008)

    def stencil(name, text, size, pos, side):
        cu = bpy.data.curves.new(name, 'FONT'); cu.body = text; cu.size = size
        cu.align_x = cu.align_y = 'CENTER'; cu.resolution_u = 2
        o = bpy.data.objects.new(name, cu); SC.collection.objects.link(o)
        me = bpy.data.meshes.new_from_object(o.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        bpy.data.objects.remove(o)
        bm = bmesh.new(); bm.from_mesh(me); bpy.data.meshes.remove(me)
        up = Vector((0, 0, 1)); right = up.cross(Vector((side, 0, 0)))
        M = Matrix((right, up, Vector((side, 0, 0)))).transposed().to_4x4(); M.translation = pos
        bm.transform(M); obj_from_bm(name, bm, "decal", "Hull", tuple(pos), smooth=0)
    for s, S in ((-1, "L"), (1, "R")):
        stencil("Serial" + S, "U.S.A. 30119744", .13, Vector((s * 1.3125, .35, 1.68)), s)

def build_travel_lock():
    b = bmesh.new(); gn = Vector((0, .665, .747))
    def on(x, y): return Vector((x, y, 1.97 - (y - 2.10) * .884)) + gn * .045
    for x in (-.22, .22):
        tube(b, [on(x, 2.72), on(x * .42, 2.22)], .028, 8)
        cyl(b, on(x - .05, 2.72), on(x + .05, 2.72), .042, seg=10)
        box(b, on(x, 2.72) - gn * .035, (.11, .09, .05), Matrix.Rotation(math.radians(-41.5), 4, 'X'))
    tube(b, [on(-.17, 2.52), on(.17, 2.52)], .020)
    tube(b, [on(-.125, 2.24), on(.125, 2.24)], .030, 8)
    for x in (-.092, .092): tube(b, [on(x, 2.25), on(x, 2.13) + gn * .06], .026, 8)
    tube(b, [on(-.11, 2.13) + gn * .06, on(.11, 2.13) + gn * .06], .026, 8)
    obj_from_bm("GunTravelLock", b, "hull", "Hull", tuple(on(0, 2.72)), bevel=.004)

# ---------------------------------------------------------------- TURRET
TC = Vector((0, .35, 2.0))          # turret ring centre

def turret_ring(z, sx, syf, syb, n=48):
    """plan outline of the cast T23 turret at one height"""
    plan = [(0, .90), (.40, .89), (.68, .76), (.86, .45), (.95, .05), (.95, -.40), (.90, -.90),
            (.81, -1.25), (.66, -1.43), (.40, -1.50), (0, -1.52)]
    full = plan + [(-x, y) for x, y in plan[-2:0:-1]]
    return [(TC.x + x * sx, TC.y + y * (syf if y > 0 else syb), z) for x, y in full]

def build_turret():
    bm = bmesh.new()
    levels = [(2.0, .84, .80, .72), (2.08, .93, .92, .92), (2.20, .98, .99, 1.0), (2.45, .98, .98, 1.03),
              (2.62, .96, .93, 1.02), (2.72, .90, .85, .99), (2.77, .80, .75, .92)]
    # bustle underside rises behind the ring
    rings = []
    for z, sx, f, b in levels:
        r = turret_ring(z, sx, f, b)
        r = [(x, y, max(z, 2.0 + max(0, TC.y - .72 - y) * .50)) for x, y, _ in r]
        rings.append(r)
    loft(bm, rings)
    lathe(bm, [(.86, 0), (.86, .08)], (TC.x, TC.y, 1.955), seg=40)
    turret = obj_from_bm("Turret", bm, "turret", "Hull", tuple(TC), bevel=.02, smooth=50)

    d = bmesh.new(); zr = 2.77
    for x, y in ((-.62, .55), (.62, .55), (0, -1.05)):        # lifting eyes
        tube(d, [(x - .07, y, zr - .03), (x - .05, y, zr + .06), (x + .05, y, zr + .06), (x + .07, y, zr - .03)], .022)
    for s in (-1, 1):                                          # side grab rails
        tube(d, [(s * .89, .42, 2.66), (s * .98, .36, 2.68), (s * .99, -.20, 2.68), (s * .90, -.28, 2.66)], .015)
    lathe(d, [(.11, 0), (.11, .035), (.07, .055)], (.02, -.30, zr), seg=16)        # ventilator dome
    lathe(d, [(.035, 0), (.035, .07), (.015, .09)], (.02, -.70, zr - .01), seg=10)  # antenna base
    cyl(d, (.02, -.70, zr + .07), (.02, -.75, zr + 1.35), .008, .003, seg=6)
    lathe(d, [(.075, 0), (.075, .05), (.05, .07)], (.55, .50, 2.72), seg=12)       # smoke mortar port
    box(d, (0, -1.22, 2.36), (.95, .16, .03))                                      # bustle rack
    tube(d, [(-.55, -1.05, 2.50), (-.55, -1.33, 2.50), (.55, -1.33, 2.50), (.55, -1.05, 2.50)], .016)
    for x in (-.55, -.18, .18, .55): tube(d, [(x, -1.33, 2.37), (x, -1.33, 2.50)], .012)
    box(d, (-.22, -1.24, 2.45), (.45, .15, .15)); box(d, (.27, -1.23, 2.43), (.28, .14, .11))
    obj_from_bm("TurretDetails", d, "turret", "Turret", tuple(TC))

    # commander's vision cupola (right side) with six vision blocks
    cc = Vector((.45, -.18, 2.75))
    c = bmesh.new()
    lathe(c, [(.34, -.02), (.34, .08), (.31, .10), (.31, .17), (.28, .19)], cc, seg=32)
    for i in range(6):
        a = math.radians(60 * i + 30); rm = Matrix.Rotation(a, 4, 'Z')
        box(c, cc + rm @ Vector((0, .325, .09)), (.19, .045, .085), rm)
    cup = obj_from_bm("Cupola", c, "turret", "Turret", tuple(cc), bevel=.006)
    h = bmesh.new()
    lathe(h, [(.25, .19), (.25, .215), (.20, .24), (.08, .25)], cc, seg=28)
    box(h, cc + Vector((0, .05, .265)), (.12, .09, .04)); box(h, cc + Vector((0, -.25, .215)), (.18, .08, .045))
    tube(h, [cc + Vector(p) for p in ((-.07, -.09, .24), (-.05, -.09, .285), (.05, -.09, .285), (.07, -.09, .24))], .011)
    obj_from_bm("CommanderHatch", h, "turret", "Cupola", tuple(cc + Vector((0, -.27, .20))), bevel=.005)

    lc = Vector((-.46, -.22, 2.76))   # loader's oval hatch
    h = bmesh.new()
    def oval(rx, ry, z): return [lc + Vector((rx * math.cos(t), ry * math.sin(t), z)) for t in (2 * math.pi * i / 28 for i in range(28))]
    loft(h, [oval(.27, .34, 0), oval(.27, .34, .045), oval(.23, .30, .07), oval(.08, .10, .08)])
    box(h, lc + Vector((-.27, 0, .045)), (.08, .28, .05))
    tube(h, [lc + Vector(p) for p in ((.10, -.07, .07), (.10, -.05, .115), (.10, .05, .115), (.10, .07, .07))], .011)
    obj_from_bm("LoaderHatch", h, "turret", "Turret", tuple(lc + Vector((-.29, 0, .03))), bevel=.006)

    # M2 .50 cal on pintle behind the hatches
    m = bmesh.new(); p = Vector((-.02, -.85, 2.76))
    cyl(m, p, p + Vector((0, 0, .26)), .032, seg=10)
    o = p + Vector((0, 0, .33))
    box(m, o, (.09, .46, .13)); box(m, o + Vector((0, -.27, 0)), (.05, .09, .09))
    for s in (-1, 1): tube(m, [o + Vector((s * .02, -.3, .03)), o + Vector((s * .08, -.36, .03)), o + Vector((s * .08, -.36, -.06))], .014)
    cyl(m, o + Vector((0, .23, .015)), o + Vector((0, .60, .015)), .034, seg=10)
    for i in range(6): lathe(m, [(.042, 0), (.042, .02)], o + Vector((0, .26 + i * .06, .015)), (0, 1, 0), 10)
    cyl(m, o + Vector((0, .60, .015)), o + Vector((0, 1.27, .015)), .017, seg=8)
    cyl(m, o + Vector((0, 1.27, .015)), o + Vector((0, 1.34, .015)), .024, seg=8)
    box(m, o + Vector((-.14, .02, -.02)), (.16, .28, .19))
    box(m, o + Vector((-.05, .02, .07)), (.14, .08, .02))
    obj_from_bm("M2Browning", m, "turret", "Turret", tuple(p), bevel=.004)

# ---------------------------------------------------------------- lights and vision devices (own parts)
def periscope(name, c, parent, group):
    """armoured rotating head with its own glass, so a camera / damage can target it"""
    c = Vector(c); b = bmesh.new()
    lathe(b, [(.085, -.035), (.085, -.018), (.07, -.012)], c, seg=16)
    box(b, c + Vector((0, -.01, .012)), (.15, .085, .05))
    box(b, c + Vector((0, .005, .043)), (.165, .115, .014))                       # brow
    for x in (-.072, .072): box(b, c + Vector((x, .040, .012)), (.012, .022, .048))
    obj_from_bm(name, b, group, parent, tuple(c), bevel=.003)
    g = bmesh.new(); box(g, c + Vector((0, .037, .012)), (.128, .012, .036))
    obj_from_bm(name + "Glass", g, "glass", name, tuple(c + Vector((0, .045, .012))))

def build_optics():
    for s, S in ((-1, "L"), (1, "R")):
        c = Vector((s * 1.08, 2.43, 1.78)); b = bmesh.new()
        lathe(b, [(.04, -.07), (.085, -.02), (.095, .05), (.082, .056), (.078, .030)], c, (0, 1, 0), 24)
        obj_from_bm("Headlight" + S, b, "hull", "Hull", tuple(c))
        g = bmesh.new(); lathe(g, [(.076, .030), (.070, .048), (.045, .060), (.012, .064)], c, (0, 1, 0), 24)
        obj_from_bm("Headlight" + S + "Lens", g, "glass", "Headlight" + S, tuple(c + Vector((0, .064, 0))))
        t = Vector((s * .95, -3.085, 1.72)); b = bmesh.new()
        box(b, t, (.15, .075, .095)); box(b, t + Vector((0, -.04, .05)), (.17, .10, .012))
        obj_from_bm("Taillight" + S, b, "hull", "Hull", tuple(t), bevel=.006)
        g = bmesh.new()
        for x in (-.032, .032): box(g, t + Vector((x, -.040, -.008)), (.045, .008, .028))
        obj_from_bm("Taillight" + S + "Lens", g, "glass", "Taillight" + S, tuple(t + Vector((0, -.045, 0))))
    periscope("DriverPeriscope", (-.62, 1.91, 2.055), "DriverHatch", "hull")
    periscope("AssistantPeriscope", (.62, 1.91, 2.055), "AssistantHatch", "hull")
    periscope("GunnerPeriscope", (.25, .80, 2.795), "Turret", "turret")
    periscope("LoaderPeriscope", (-.35, .52, 2.795), "Turret", "turret")
    cc = Vector((.45, -.18, 2.75)); g = bmesh.new()
    for i in range(6):
        rm = Matrix.Rotation(math.radians(60 * i + 30), 4, 'Z')
        box(g, cc + rm @ Vector((0, .352, .09)), (.14, .010, .045), rm)
    obj_from_bm("CupolaGlass", g, "glass", "Cupola", tuple(cc))

# ---------------------------------------------------------------- GUN
PIV = Vector((0, 1.10, 2.36))      # trunnion

def build_gun():
    bm = bmesh.new()   # rounded cast mantlet (M62 mount)
    def sec(y, hx, hz, e=.45):
        out = []
        for i in range(32):
            t = 2 * math.pi * i / 32; c, s = math.cos(t), math.sin(t)
            out.append((hx * math.copysign(abs(c) ** e, c), y, PIV.z + hz * math.copysign(abs(s) ** e, s)))
        return out
    loft(bm, [sec(1.08, .50, .27), sec(1.30, .50, .27), sec(1.39, .47, .245), sec(1.45, .36, .19, .6)])
    lathe(bm, [(.17, 0), (.165, .12), (.13, .24), (.115, .26)], (0, 1.43, PIV.z), (0, 1, 0), 28)
    for x in (-.30, .28):   # coax and telescope openings
        lathe(bm, [(.055, 0), (.055, .035), (.035, .045)], (x, 1.44, PIV.z), (0, 1, 0), 14)
    cyl(bm, (-.30, 1.47, PIV.z), (-.30, 1.66, PIV.z), .018, seg=8)
    bolt_circle(bm, (0, 1.446, PIV.z), (0, 1, 0), .178, 8, .014)
    obj_from_bm("Mantlet", bm, "turret", "Turret", tuple(PIV), bevel=.012, smooth=45)

    b = bmesh.new()    # 76 mm M1A2 tube: separate so it can recoil
    lathe(b, [(.108, 0), (.108, .35), (.094, .40), (.078, 1.3), (.058, 2.75), (.058, 2.80), (.064, 2.81), (.064, 2.86)],
          (0, 1.55, PIV.z), (0, 1, 0), 24)
    barrel = obj_from_bm("Barrel", b, "turret", "Mantlet", (0, 1.55, PIV.z), bevel=.004)
    k = bmesh.new()    # double-baffle muzzle brake
    lathe(k, [(.066, 0), (.094, .02), (.094, .29), (.075, .32)], (0, 4.40, PIV.z), (0, 1, 0), 24)
    brake = obj_from_bm("MuzzleBrake", k, "turret", "Barrel", (0, 4.40, PIV.z), bevel=.004)
    cut = bmesh.new()
    for y in (4.495, 4.625): box(cut, (0, y, PIV.z), (.4, .075, .10))
    cyl(cut, (0, 4.3, PIV.z), (0, 4.9, PIV.z), .039, seg=24)
    boolean(brake, cut)

# ---------------------------------------------------------------- RUNNING GEAR
XT, TW = 1.13, .584                       # track centre line, 23 in wide
RW_R, RW_Z = .262, .345
BOGIE_Y = (1.38, 0.0, -1.38)
SPR = (2.60, .73, .315)                   # y, z, pitch radius (front drive)
IDL = (-2.55, .66, .285)
ROLL = [(1.93, .87, .09), (.69, .83, .14), (-.69, .83, .14), (-1.93, .87, .09)]

def wheel_mesh(bm, x, y, z, R, hub=True):
    """dual HVSS road wheel/idler: two rubber-tyred discs, centre guide passes between"""
    for s in (-1, 1):
        o = (x + s * .095, y, z)
        lathe(bm, [(R - .045, -.055), (R - .006, -.062), (R, -.05), (R, .05), (R - .006, .062), (R - .045, .055),
                   (R - .06, .03), (R * .45, .015), (R * .40, .045), (.07, .055), (.06, .08), (.02, .085)]
              if s > 0 else
              [(.02, -.085), (.06, -.08), (.07, -.055), (R * .40, -.045), (R * .45, -.015), (R - .06, -.03),
               (R - .045, -.055), (R - .006, -.062), (R, -.05), (R, .05), (R - .006, .062), (R - .045, .055)],
              o, (1, 0, 0), 24)
        if hub:
            f = (x + s * .15, y, z)
            bolt_circle(bm, (x + s * (.095 + .02), y, z), (s, 0, 0), R * .55, 8, .017)
            bolt_circle(bm, (x + s * (.095 + .08), y, z), (s, 0, 0), .045, 6, .008)
    cyl(bm, (x - .09, y, z), (x + .09, y, z), .07, seg=12)

def sprocket_mesh(bm, x, y, z):
    R = SPR[2]
    for s in (-1, 1):
        px = x + s * .20
        N = 13; outer, inner = [], []
        for i in range(N):
            a = 2 * math.pi * i / N
            for da, rr in ((-.16, R - .035), (-.07, R + .040), (.07, R + .040), (.16, R - .035)):
                outer.append((y + rr * math.cos(a + da), z + rr * math.sin(a + da)))
                inner.append((y + (R - .095) * math.cos(a + da), z + (R - .095) * math.sin(a + da)))
        rings = [[(px + dx, p[0], p[1]) for p in loop] for dx, loop in
                 ((-.022, inner), (-.022, outer), (.022, outer), (.022, inner), (-.022, inner))]
        loft(bm, rings, False, False)
        for i in range(6):
            a = 2 * math.pi * i / 6; rm = Matrix.Rotation(a, 4, 'X')
            box(bm, Vector((px, y, z)) + rm @ Vector((0, 0, .15)), (.03, .055, .16), rm)
        bolt_circle(bm, (px + s * .022, y, z), (s, 0, 0), R - .065, 13, .014)
    lathe(bm, [(.10, -.21), (.19, -.18), (.14, -.05), (.14, .05), (.19, .18), (.11, .24), (.05, .27)], (x, y, z), (1, 0, 0), 24)

def track_path():
    """belt around idler / road wheels / sprocket / return rollers, in the y-z plane"""
    T = .075                                   # pitch line offset from the wheel surface
    circles = [(SPR[0], SPR[1], SPR[2]), (BOGIE_Y[0] + .31, RW_Z, RW_R + .03),
               (BOGIE_Y[-1] - .31, RW_Z, RW_R + .03), (IDL[0], IDL[1], IDL[2] + .03)]
    pts = []
    for cy, cz, r in circles:
        pts += [Vector((cy + r * math.cos(2 * math.pi * i / 90), cz + r * math.sin(2 * math.pi * i / 90))) for i in range(90)]
    for y, z, r in ROLL:
        pts.append(Vector((y, z + r + .02)))
    pts.sort(key=lambda p: (p.x, p.y))
    def half(seq):
        h = []
        for p in seq:
            while len(h) > 1 and (h[-1] - h[-2]).cross(p - h[-2]) <= 0: h.pop()
            h.append(p)
        return h[:-1]
    return half(pts) + half(pts[::-1])

def link_mesh(bm, M, pitch):
    """one T66-style link in local space: x across, y along, z outward"""
    def b(c, s): box(bm, M @ Vector(c), s, M.to_3x3().to_4x4())
    w = TW / 2
    for x in (-.155, .155): b((x, 0, .012), (.245, pitch * .80, .055))     # shoe halves
    for x in (-.155, .155): b((x, 0, .047), (.245, pitch * .30, .020))     # grouser
    for x in (-w, 0, w): b((x, pitch * .47, 0), (.045, pitch * .30, .055))  # end / centre connectors
    b((0, 0, -.005), (.07, pitch * .7, .04))
    b((0, 0, -.06), (.035, pitch * .45, .085))                              # centre guide horn

def build_running():
    path = track_path()
    seg = [(path[i], path[(i + 1) % len(path)]) for i in range(len(path))]
    total = sum((b - a).length for a, b in seg)
    n = round(total / .1524); pitch = total / n
    def at(s):
        s %= total
        for a, b in seg:
            L = (b - a).length
            if s <= L and L > 0: return a.lerp(b, s / L), (b - a).normalized()
            s -= L
        return seg[0][0], (seg[0][1] - seg[0][0]).normalized()
    bm = bmesh.new()
    for i in range(n):
        p, t = at(i * pitch)
        fwd = Vector((0, t.x, t.y)); out = Vector((0, t.y, -t.x))   # outward for CCW loop
        side = fwd.cross(out)
        M = Matrix((side, fwd, out)).transposed().to_4x4(); M.translation = (0, p.x, p.y)
        link_mesh(bm, M, pitch)
    bm.transform(Matrix.Translation((XT, 0, 0)))
    tr = obj_from_bm("TrackR", bm, "running", "Hull", (XT, 0, 0))
    tl = bpy.data.objects.new("TrackL", tr.data); SC.collection.objects.link(tl); tl.location = (-XT, 0, 0)
    PARTS["TrackL"] = (tl, "running", "Hull")

    protos = {}
    def place(name, key, maker, pos, parent):
        if key not in protos:
            bm = bmesh.new(); maker(bm)
            protos[key] = obj_from_bm(name, bm, "running", parent, (0, 0, 0))
            ob = protos[key]; ob.location = pos
        else:
            ob = bpy.data.objects.new(name, protos[key].data); SC.collection.objects.link(ob)
            ob.location = pos; PARTS[name] = (ob, "running", parent)
    for s, S in ((1, "R"), (-1, "L")):
        x = s * XT
        for i, by in enumerate(BOGIE_Y):
            def bogie(bm):
                # authored for the right side, centred on (XT, 0, RW_Z)
                prism_x(bm, [(-.20, .12), (.20, .12), (.27, .40), (.16, .50), (-.16, .50), (-.27, .40)], -.30, -.16)
                box(bm, (-.20, 0, .25), (.14, .30, .34))
                box(bm, (-.04, 0, .37), (.20, .26, .14))
                cyl(bm, (-.04, -.31, 0), (-.04, .31, 0), .032, seg=8)
                for k in (-1, 1):
                    for xx in (-.038, .038):
                        prism_x(bm, [(k * .02, .20), (k * .31, -.05), (k * .34, .02), (k * .10, .30)], xx - .012, xx + .012)
                    cyl(bm, (-.20, k * .31, 0), (.0, k * .31, 0), .045, seg=10)
                    lathe(bm, [(.07, 0)] + [(r, .02 + j * .03 + d) for j in range(7) for r, d in ((.072, 0), (.05, .012))] + [(.05, .24)],
                          (0, k * .02, .26), (0, k, 0), 12)     # horizontal volute spring
                cyl(bm, (0, -.29, .29), (0, .29, .29), .03, seg=8)
                cyl(bm, (-.16, -.16, .43), (.12, -.16, .40), .04, seg=8)          # shock absorber
                cyl(bm, (.12, -.16, .40), (.06, -.31, .06), .028, seg=8)
                bolts(bm, [(-.16, y, z) for y in (-.14, 0, .14) for z in (.20, .44)], (1, 0, 0), .022)
            def mk(bm, s=s):
                bogie(bm)
                if s < 0:
                    bm.transform(Matrix.Diagonal((-1, 1, 1, 1))); bmesh.ops.reverse_faces(bm, faces=bm.faces)
            place(f"Bogie{S}{i+1}", "bogie" + S, mk, (x, by, RW_Z), "Hull")
            for j, dy in enumerate((.31, -.31)):
                place(f"RoadWheel{S}{i*2+j+1}", "wheel", lambda bm: wheel_mesh(bm, 0, 0, 0, RW_R), (x, by + dy, RW_Z), f"Bogie{S}{i+1}")
        place("Sprocket" + S, "spr", lambda bm: sprocket_mesh(bm, 0, 0, 0), (x, SPR[0], SPR[1]), "Hull")
        place("Idler" + S, "idl", lambda bm: wheel_mesh(bm, 0, 0, 0, IDL[2] - .02), (x, IDL[0], IDL[1]), "Hull")
        for i, (y, z, r) in enumerate(ROLL):
            def roller(bm):
                for xx in (-.11, .11): lathe(bm, [(.05, -.035), (r, -.03), (r, .03), (.05, .035)], (xx, 0, 0), (1, 0, 0), 14)
                cyl(bm, (-.2, 0, 0), (.2, 0, 0), .035, seg=8)
            place(f"Roller{S}{i+1}", "roller", roller, (x, y, z), "Hull")

# ---------------------------------------------------------------- SHELL (M62 APC-T, fixed round)
def build_shell():
    o = Vector((5, 0, 0))
    p = bmesh.new()   # steel body, driving bands, APC cap, ballistic windscreen, tracer
    lathe(p, [(.020, .000), (.031, .000), (.0362, .012), (.0381, .020), (.0392, .022), (.0392, .046), (.0378, .048),
              (.0378, .056), (.0392, .058), (.0392, .070), (.0378, .072), (.0378, .178), (.0362, .180), (.0362, .186),
              (.0376, .188), (.0372, .215), (.0345, .232), (.0335, .236), (.0335, .240), (.0322, .248), (.0270, .280),
              (.0195, .310), (.0110, .338), (.0040, .353), (.0006, .356)], o + Vector((0, 0, .505)), seg=48)
    obj_from_bm("Projectile", p, "shell", None, tuple(o + Vector((0, 0, .505))), bevel=0)
    c = bmesh.new()   # 539 mm brass case
    lathe(c, [(.0465, 0), (.0465, .006), (.0440, .009), (.0436, .012), (.0447, .016), (.0438, .150), (.0428, .420),
              (.0398, .465), (.0394, .539), (.0378, .539), (.0378, .470), (.0405, .420), (.0415, .020), (.010, .015)], o, seg=48)
    obj_from_bm("Casing", c, "shell", None, tuple(o))
    pr = bmesh.new()
    lathe(pr, [(.0125, -.003), (.0125, .001), (.009, .002)], o, seg=24)
    lathe(pr, [(.004, -.004), (.004, -.003)], o, seg=12)
    obj_from_bm("Primer", pr, "shell", "Casing", tuple(o))

# ---------------------------------------------------------------- markings
def build_markings():
    def star(bm, c, u, v, R):
        c, u, v = Vector(c), Vector(u), Vector(v)
        pts = [c + (u * math.sin(i * math.pi / 5) + v * math.cos(i * math.pi / 5)) * (R if i % 2 == 0 else R * .382) for i in range(10)]
        ctr = bm.verts.new(c); vs = [bm.verts.new(p) for p in pts]
        for i in range(10): bm.faces.new((ctr, vs[i], vs[(i + 1) % 10]))
    bm = bmesh.new()
    gn = Vector((0, .663, .749)); gu = Vector((1, 0, 0)); gv = Vector((0, -.749, .663))
    star(bm, Vector((0, 2.80, 1.341)) + gn * .0025, gu, gv, .17)
    obj_from_bm("Stars", bm, "decal", "Hull")
    t = bmesh.new()
    for s in (-1, 1): star(t, (s * 1.0, .18, 2.43), (0, s, 0), (0, 0, 1), .23)
    bmesh.ops.subdivide_edges(t, edges=t.edges[:], cuts=5, use_grid_fill=True)
    ob = obj_from_bm("TurretStars", t, "decal", "Turret", tuple(TC))
    m = ob.modifiers.new("wrap", 'SHRINKWRAP'); m.target = PARTS["Turret"][0]
    m.wrap_method = 'NEAREST_SURFACEPOINT'; m.wrap_mode = 'ABOVE_SURFACE'; m.offset = .0035
    bpy.context.view_layer.objects.active = ob; bpy.ops.object.modifier_apply(modifier=m.name)

build_hull(); build_travel_lock(); build_small_hardware(); build_turret(); build_optics(); build_gun(); build_running(); build_shell(); build_markings()

# ---------------------------------------------------------------- modifiers
def select(obs):
    bpy.ops.object.select_all(action='DESELECT')
    for o in obs: o.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]

unique = {}
for name, (ob, g, par) in PARTS.items():
    unique.setdefault(ob.data.name, ob)
for ob in unique.values():
    me = ob.data
    users = [o for o, _, _ in PARTS.values() if o.data == me]
    for o in users[1:]: o.data = me.copy()           # modifiers can't apply to shared data
    select([ob])
    if ob["bevel"] > 0:
        m = ob.modifiers.new("bev", 'BEVEL'); m.width = ob["bevel"]; m.segments = 1
        m.limit_method = 'ANGLE'; m.angle_limit = math.radians(40); m.use_clamp_overlap = True
        bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(ob["smooth"]))
    w = ob.modifiers.new("wn", 'WEIGHTED_NORMAL'); w.keep_sharp = True
    bpy.ops.object.modifier_apply(modifier=w.name)
    for o in users[1:]: o.data = ob.data

bpy.context.view_layer.update()
for name, (ob, g, par) in PARTS.items():
    if par:
        mw = ob.matrix_world.copy(); ob.parent = PARTS[par][0]
        ob.matrix_parent_inverse = PARTS[par][0].matrix_world.inverted(); ob.matrix_world = mw
    bpy.context.view_layer.update()

# ---------------------------------------------------------------- paint: bake colour + AO into atlases
SC.render.engine = 'CYCLES'; SC.cycles.device = 'CPU'
SC.world = bpy.data.worlds.new("w")

def paint(name, base, rough=.7, metal=0.0, dust=True, ao_dist=.35, grime=.25):
    m = bpy.data.materials.new(name); m.use_nodes = True; nt = m.node_tree; N = nt.nodes; L = nt.links
    N.clear()
    geo = N.new('ShaderNodeNewGeometry')
    def mix(a, b, f, mode='MIX'):
        x = N.new('ShaderNodeMix'); x.data_type = 'RGBA'; x.blend_type = mode
        for sock, val in ((x.inputs[0], f), (x.inputs[6], a), (x.inputs[7], b)):
            if hasattr(val, "node"): L.new(val, sock)
            else: sock.default_value = val
        return x.outputs[2]
    def noise(scale, lo, hi):
        t = N.new('ShaderNodeTexNoise'); t.inputs['Scale'].default_value = scale; t.inputs['Detail'].default_value = 8
        L.new(geo.outputs['Position'], t.inputs['Vector'])
        r = N.new('ShaderNodeMapRange'); r.inputs[1].default_value = lo; r.inputs[2].default_value = hi
        L.new(t.outputs['Fac'], r.inputs[0]); return r.outputs[0]
    col = mix((*base, 1), (*[c * .72 for c in base], 1), noise(1.6, .42, .68))       # tonal fading
    col = mix(col, (*[min(1, c * 1.35 + .01) for c in base], 1), noise(14, .60, .80))
    mp = N.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = (14, 14, .9)
    L.new(geo.outputs['Position'], mp.inputs['Vector'])
    st = N.new('ShaderNodeTexNoise'); st.inputs['Scale'].default_value = 1; st.inputs['Detail'].default_value = 4
    L.new(mp.outputs[0], st.inputs['Vector'])
    sr = N.new('ShaderNodeMapRange'); sr.inputs[1].default_value = .56; sr.inputs[2].default_value = .76; sr.inputs[4].default_value = .55
    L.new(st.outputs['Fac'], sr.inputs[0])
    col = mix(col, (*[c * .50 for c in base], 1), sr.outputs[0])                      # rain streaks
    col = mix(col, (.030, .022, .016, 1), noise(38, .70, .73))                        # paint chips
    # edge wear: bevel normal differs from true normal on sharp edges
    bev = N.new('ShaderNodeBevel'); bev.inputs['Radius'].default_value = .018; bev.samples = 6
    dot = N.new('ShaderNodeVectorMath'); dot.operation = 'DOT_PRODUCT'
    L.new(bev.outputs[0], dot.inputs[0]); L.new(geo.outputs['Normal'], dot.inputs[1])
    edge = N.new('ShaderNodeMapRange'); edge.inputs[1].default_value = .985; edge.inputs[2].default_value = .90
    L.new(dot.outputs['Value'], edge.inputs[0])
    mul = N.new('ShaderNodeMath'); mul.operation = 'MULTIPLY'; L.new(edge.outputs[0], mul.inputs[0]); L.new(noise(30, .42, .62), mul.inputs[1])
    col = mix(col, (.11, .085, .06, 1), mul.outputs[0])
    if dust:   # dried mud rising from the ground
        sep = N.new('ShaderNodeSeparateXYZ'); L.new(geo.outputs['Position'], sep.inputs[0])
        h = N.new('ShaderNodeMapRange'); h.inputs[1].default_value = 1.25; h.inputs[2].default_value = .15
        L.new(sep.outputs['Z'], h.inputs[0])
        f = N.new('ShaderNodeMath'); f.operation = 'MULTIPLY'; L.new(h.outputs[0], f.inputs[0]); L.new(noise(4, .30, .72), f.inputs[1])
        col = mix(col, (.17, .125, .075, 1), f.outputs[0])
    ao = N.new('ShaderNodeAmbientOcclusion'); ao.inputs['Distance'].default_value = ao_dist; ao.samples = 8
    am = N.new('ShaderNodeMapRange'); am.inputs[1].default_value = .15; am.inputs[2].default_value = 1; am.inputs[3].default_value = grime
    L.new(ao.outputs['AO'], am.inputs[0])
    final = mix((0, 0, 0, 1), col, am.outputs[0])
    em = N.new('ShaderNodeEmission'); L.new(final, em.inputs['Color'])
    out = N.new('ShaderNodeOutputMaterial'); L.new(em.outputs[0], out.inputs['Surface'])
    tex = N.new('ShaderNodeTexImage'); tex.name = "BAKE"; N.active = tex
    m["rough"] = rough; m["metal"] = metal
    return m

OD = (.082, .088, .036)          # olive drab (linear)
MATS = {"hull": paint("hull", OD), "turret": paint("turret", OD, dust=False),
        "running": paint("running", (.062, .064, .034)), "shell": paint("shell", OD, dust=False, grime=.6),
        "decal": paint("decal", (.72, .72, .66), dust=False),
        "glass": paint("glass", (.015, .030, .040), rough=.08, metal=.2, dust=False, grime=1)}
LAMP = paint("lamp", (.62, .64, .55), rough=.05, metal=.6, dust=False, grime=1)
REDLAMP = paint("redlamp", (.30, .008, .006), rough=.1, dust=False, grime=1)
TRACKM = paint("track", (.035, .030, .027), ao_dist=.15)
STEEL = paint("apc", (.045, .047, .045), rough=.45, metal=.5, dust=False, grime=.6)
BRASS = paint("brass", (.55, .32, .07), rough=.3, metal=1, dust=False, grime=.6)
for name, (ob, g, par) in PARTS.items():
    m = {"Projectile": STEEL, "Casing": BRASS, "Primer": BRASS}.get(name, MATS[g])
    if name.startswith("Track"): m = TRACKM
    if name.startswith("Headlight") and name.endswith("Lens"): m = LAMP
    if name.startswith("Taillight") and name.endswith("Lens"): m = REDLAMP
    ob.data.materials.clear(); ob.data.materials.append(m)

RES = {"hull": 2048, "turret": 2048, "running": 1024, "shell": 512, "decal": 64, "glass": 512}
IMAGES = {}
QUICK = "--quick" in ARGS
os.makedirs(OUT + "/textures", exist_ok=True)
bpy.context.view_layer.update()
for g, res in RES.items():
    seen, obs = set(), []
    for name, (ob, gg, _) in PARTS.items():
        if gg == g and ob.data.name not in seen: seen.add(ob.data.name); obs.append(ob)
    select(obs)
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=.002)
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.average_islands_scale()
    bpy.ops.uv.pack_islands(margin=.002)
    bpy.ops.object.mode_set(mode='OBJECT')
    img = bpy.data.images.new("T_" + g, res // (4 if QUICK else 1), res // (4 if QUICK else 1)); IMAGES[g] = img
    for o in obs:
        for m in o.data.materials: m.node_tree.nodes["BAKE"].image = img
    # hide linked duplicates so they don't z-fight the baked instance
    hidden = [o for o, gg, _ in PARTS.values() if o not in obs and any(o.data == q.data and (o.matrix_world.translation - q.matrix_world.translation).length < 1e-4 for q in obs)]
    for o in hidden: o.hide_render = True
    select(obs)
    SC.cycles.samples = 4 if QUICK else 24
    bpy.ops.object.bake(type='EMIT', margin=4, use_clear=True)
    for o in hidden: o.hide_render = False
    img.filepath_raw = f"{OUT}/textures/T_{g}.png"; img.file_format = 'PNG'; img.save()
    print("baked", g, flush=True)

NORMALS = {}
for g, strength, scale in (("hull", .25, 55), ("turret", .7, 38)):
    seen, obs = set(), []
    for name, (ob, gg, _) in PARTS.items():
        if gg == g and ob.data.name not in seen: seen.add(ob.data.name); obs.append(ob)
    res = RES[g] // (4 if QUICK else 2)
    img = bpy.data.images.new("N_" + g, res, res); img.colorspace_settings.name = 'Non-Color'; NORMALS[g] = img
    for m in {m for o in obs for m in o.data.materials}:
        N = m.node_tree.nodes; L = m.node_tree.links
        tc = N.new('ShaderNodeNewGeometry'); t = N.new('ShaderNodeTexNoise')
        t.inputs['Scale'].default_value = scale; t.inputs['Detail'].default_value = 3
        L.new(tc.outputs['Position'], t.inputs['Vector'])
        bu = N.new('ShaderNodeBump'); bu.inputs['Strength'].default_value = strength; bu.inputs['Distance'].default_value = .012
        L.new(t.outputs['Fac'], bu.inputs['Height'])
        d = N.new('ShaderNodeBsdfDiffuse'); L.new(bu.outputs[0], d.inputs['Normal'])
        L.new(d.outputs[0], next(n for n in N if n.type == 'OUTPUT_MATERIAL').inputs['Surface'])
        N["BAKE"].image = img; N.active = N["BAKE"]
    select(obs); SC.cycles.samples = 4
    bpy.ops.object.bake(type='NORMAL', margin=6, use_clear=True)
    img.filepath_raw = f"{OUT}/textures/N_{g}.png"; img.file_format = 'PNG'; img.save()

# swap to the game material (what Roblox SurfaceAppearance / TextureID will show)
game = {}
for name, (ob, g, par) in PARTS.items():
    old = ob.data.materials[0]
    if "rough" not in old: continue          # shared mesh already swapped
    key = (g, old["rough"], old["metal"])
    if key not in game:
        m = bpy.data.materials.new(f"M_{g}_{len(game)}"); m.use_nodes = True
        bsdf = m.node_tree.nodes["Principled BSDF"]
        t = m.node_tree.nodes.new('ShaderNodeTexImage'); t.image = IMAGES[g]
        m.node_tree.links.new(t.outputs['Color'], bsdf.inputs['Base Color'])
        if g in NORMALS:
            tn = m.node_tree.nodes.new('ShaderNodeTexImage'); tn.image = NORMALS[g]
            nm = m.node_tree.nodes.new('ShaderNodeNormalMap')
            m.node_tree.links.new(tn.outputs['Color'], nm.inputs['Color'])
            m.node_tree.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
        bsdf.inputs['Roughness'].default_value = old["rough"]; bsdf.inputs['Metallic'].default_value = old["metal"]
        game[key] = m
    ob.data.materials[0] = game[key]

# ---------------------------------------------------------------- report
report = {}
for name, (ob, g, par) in PARTS.items():
    ob.data.calc_loop_triangles(); report[name] = len(ob.data.loop_triangles)
tank = sum(v for k, v in report.items() if PARTS[k][1] != "shell")
print("TRIS tank", tank, "max part", max(report.items(), key=lambda kv: kv[1]))
print(json.dumps(report))
bpy.ops.wm.save_as_mainfile(filepath=OUT + "/sherman.blend", compress=True)

# ---------------------------------------------------------------- export
def export():
    k = 1 / STUD
    def fbx(path, names):
        select([PARTS[n][0] for n in names])
        bpy.ops.export_scene.fbx(filepath=path, use_selection=True, global_scale=k, apply_unit_scale=True,
                                 apply_scale_options='FBX_SCALE_UNITS', axis_forward='-Z', axis_up='Y',
                                 bake_space_transform=True, path_mode='COPY', embed_textures=True,
                                 mesh_smooth_type='FACE', add_leaf_bones=False, bake_anim=False)
    fbx(OUT + "/Sherman_M4A3_76W.fbx", [n for n in PARTS if PARTS[n][1] != "shell"])
    fbx(OUT + "/Shell_76mm_M62.fbx", [n for n in PARTS if PARTS[n][1] == "shell"])
    # pivots + hierarchy in Roblox axes (x, up, -forward), studs
    def rb(v): return [round(v.x * k, 4), round(v.z * k, 4), round(-v.y * k, 4)]
    h = PARTS["Hull"][0]; cs = [h.matrix_world @ Vector(c) for c in h.bound_box]
    hc = rb(sum(cs, Vector()) / 8)
    lines = ["-- generated by build.py: pivot positions (studs, model space) and parent of each part",
             "return {", f"\t_hullCenter = Vector3.new({hc[0]}, {hc[1]}, {hc[2]}),"]
    for n, (ob, g, par) in PARTS.items():
        if g == "shell": continue
        p = rb(ob.matrix_world.translation)
        lines.append(f'\t{n} = {{ parent = {json.dumps(par) if par else "nil"}, pivot = Vector3.new({p[0]}, {p[1]}, {p[2]}) }},')
    lines.append("}")
    open(OUT + "/ShermanPivots.lua", "w").write("\n".join(lines) + "\n")
    json.dump(report, open(OUT + "/triangles.json", "w"), indent=1)

# ---------------------------------------------------------------- preview renders
def render(views, res=(1000, 650), samples=24, prefix="view"):
    SC.world.use_nodes = True
    bg = SC.world.node_tree.nodes["Background"]; bg.inputs[0].default_value = (.55, .62, .72, 1); bg.inputs[1].default_value = .9
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", 'SUN')); SC.collection.objects.link(sun)
    sun.data.energy = 3.5; sun.rotation_euler = (math.radians(48), 0, math.radians(145)); sun.data.angle = .05
    gm = bpy.data.meshes.new("g"); b = bmesh.new()
    bmesh.ops.create_grid(b, x_segments=1, y_segments=1, size=40); b.to_mesh(gm); b.free()
    gnd = bpy.data.objects.new("gnd", gm); SC.collection.objects.link(gnd); gnd.location.z = -.03
    m = bpy.data.materials.new("gm"); m.use_nodes = True
    m.node_tree.nodes["Principled BSDF"].inputs[0].default_value = (.28, .26, .22, 1); gm.materials.append(m)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); SC.collection.objects.link(cam); SC.camera = cam
    SC.render.resolution_x, SC.render.resolution_y = res; SC.cycles.samples = samples
    SC.view_settings.view_transform = 'Standard'; SC.cycles.use_denoising = True
    for name, pos, tgt, lens in views:
        for o, g, _ in PARTS.values(): o.hide_render = (g == "shell") != (name == "shell")
        cam.location = pos; cam.data.lens = lens
        cam.rotation_euler = (Vector(tgt) - Vector(pos)).to_track_quat('-Z', 'Y').to_euler()
        SC.render.filepath = f"{OUT}/{prefix}_{name}.png"; bpy.ops.render.render(write_still=True)

if "--export" in ARGS: export()
if "--render" in ARGS:
    render([("front34", (7.5, 9, 4.2), (0, .3, 1.3), 55), ("rear34", (-7.5, -9, 4.6), (0, -.3, 1.3), 55),
            ("side", (15, .4, 1.7), (0, .4, 1.5), 75), ("front", (0, 14, 2.0), (0, 0, 1.6), 85),
            ("top", (0.01, .3, 15), (0, .4, 0), 65), ("detail", (-4.2, 4.6, 3.6), (0, .7, 1.8), 60),
            ("shell", (5.0, -2.6, .75), (5.0, 0, .43), 60)])
