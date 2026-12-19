#!/usr/bin/env python3
"""
Floating stylized olive animatronic-fox head (Blender / bpy script).

Run inside Blender :  blender -b -P character_head.py -- --render out.png
or with pip `bpy`   :  python character_head.py --render out.png

Every part is built from procedural *lofts* (stacked cross-section rings),
*lathes* (profile revolves), *spline sweeps* and *surface-projected patches* -
no UV-sphere / cube / cone / cylinder primitives are used as finished geometry.

Head-local axes: +Z up, -Y = face direction, +X = viewer's right (front view).
"""
import sys
import random
from math import pi, sin, cos, sqrt, exp, radians

import bpy
import bmesh
from mathutils import Vector as _V, Matrix


def V(x=0.0, y=0.0, z=0.0):
    return _V((x, y, z))


# =============================================================================
# CONFIGURATION
# =============================================================================
CFG = dict(
    # --- render / camera
    res=(552, 981), samples=48,
    cam_dist=15.0, cam_lens=85, look_at=V(0.0, 0.0, 0.25),
    # --- head pose (degrees): pitch(X, +down) roll(Y) yaw(Z, - = face turns to viewer's left)
    pose=(8.0, 9.0, -26.0),
    # --- resolution
    ring_seg=96, rows=52, sweep_n=30, sweep_ring=18,
    # --- cranium: z-range and half-extents
    z_bot=-0.55, z_top=1.15, rx=1.05, ry=0.95,
    # --- muzzle / lip
    lip_z=-0.55, muzzle_rx=0.80, muzzle_ry=1.05, muzzle_cy=-0.45,
    # --- jaw
    jaw_open=21.0, jaw_hinge=V(0.0, 0.55, -0.57), jaw_depth=0.78,
    # --- eye socket (angle from front, t along cranium height)
    eye_theta=radians(37), eye_t=0.53, eye_R=0.245,
    # --- eyepatch band: (theta, t) start/end, half width in t, standoff
    band_a=(radians(-80), 0.58), band_b=(radians(44), 0.80), band_hw=0.10, band_off=0.03,
    # --- ears
    ear_base=V(0.88, 0.12, 0.70), ear_W=0.50, ear_H=0.80, ear_roll=15.0, ear_back=-13.0,
    # --- teeth
    n_up=24, n_low=21,
)

COL = dict(
    olive=(0.215, 0.205, 0.022), olive2=(0.33, 0.30, 0.04), olive_dark=(0.10, 0.095, 0.012),
    purple=(0.075, 0.025, 0.24), star=(0.62, 0.58, 0.78),
    tooth=(0.80, 0.78, 0.68), mouth=(0.004, 0.004, 0.008), metal=(0.10, 0.12, 0.19),
    rod=(0.60, 0.62, 0.66), nose=(0.015, 0.015, 0.02), sclera=(0.72, 0.68, 0.45),
    iris=(0.55, 0.38, 0.06), pupil=(0.005, 0.004, 0.003),
)

# =============================================================================
# MATERIALS
# =============================================================================
def make_mat(name, col, col2=None, rough=0.55, metal=0.0, bump=0.0, bump_scale=60.0):
    """Principled material; optional colour mottling (noise->ramp) and micro bump."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Base Color"].default_value = (*col, 1)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    if col2:
        n = nt.nodes.new("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = 5.0
        n.inputs["Detail"].default_value = 6.0
        nt.links.new(tc.outputs["Object"], n.inputs["Vector"])
        r = nt.nodes.new("ShaderNodeValToRGB")
        r.color_ramp.elements[0].color = (*col, 1); r.color_ramp.elements[1].color = (*col2, 1)
        nt.links.new(n.outputs["Fac"], r.inputs["Fac"])
        nt.links.new(r.outputs["Color"], bsdf.inputs["Base Color"])
    if bump > 0:
        n2 = nt.nodes.new("ShaderNodeTexNoise"); n2.inputs["Scale"].default_value = bump_scale
        n2.inputs["Detail"].default_value = 10.0
        nt.links.new(tc.outputs["Object"], n2.inputs["Vector"])
        b = nt.nodes.new("ShaderNodeBump"); b.inputs["Strength"].default_value = bump
        nt.links.new(n2.outputs["Fac"], b.inputs["Height"])
        nt.links.new(b.outputs["Normal"], bsdf.inputs["Normal"])
    return m


def build_materials():
    return dict(
        olive=make_mat("Olive", COL["olive"], COL["olive2"], 0.7, bump=0.35),
        olive_dark=make_mat("OliveDark", COL["olive_dark"], COL["olive"], 0.85, bump=0.3),
        purple=make_mat("Purple", COL["purple"], None, 0.6, bump=0.5, bump_scale=140),
        star=make_mat("Star", COL["star"], None, 0.5),
        tooth=make_mat("Tooth", COL["tooth"], (0.62, 0.58, 0.45), 0.35),
        mouth=make_mat("Mouth", COL["mouth"], None, 0.9),
        metal=make_mat("Metal", COL["metal"], None, 0.35, 0.8),
        rod=make_mat("Rod", COL["rod"], None, 0.3, 0.9),
        nose=make_mat("Nose", COL["nose"], None, 0.25),
        sclera=make_mat("Sclera", COL["sclera"], (0.55, 0.5, 0.3), 0.25),
        iris=make_mat("Iris", COL["iris"], None, 0.2),
        pupil=make_mat("Pupil", COL["pupil"], None, 0.1),
    )

# =============================================================================
# GEOMETRY HELPERS
# =============================================================================
def spline(pts, n):
    """Uniform Catmull-Rom through control points -> n smooth samples."""
    P = [pts[0]] + list(pts) + [pts[-1]]
    segs, out = len(pts) - 1, []
    for k in range(n):
        u = k / (n - 1) * segs
        i = min(int(u), segs - 1); t = u - i
        p0, p1, p2, p3 = P[i], P[i + 1], P[i + 2], P[i + 3]
        out.append(0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                          + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3))
    return out


def frame(az, up=V(0, 0, 1)):
    """Right-handed orthonormal frame (ax, ay, az) with az as main axis."""
    az = az.normalized()
    ay = up - az * up.dot(az)
    if ay.length < 1e-4:
        ay = V(0, 1, 0) - az * az.y
    ay.normalize()
    return ay.cross(az), ay, az


def lathe(profile, seg, origin, fr, sx=1.0, sy=1.0, phi0=0.0, phi1=2 * pi):
    """Revolve a (radius, height) profile about fr[2]; r=0 rows become poles."""
    ax, ay, az = fr
    full = abs((phi1 - phi0) - 2 * pi) < 1e-6
    cols = seg if full else seg + 1
    rings = []
    for r, h in profile:
        rings.append([origin + ax * (r * sx * cos(phi0 + (phi1 - phi0) * j / seg))
                      + ay * (r * sy * sin(phi0 + (phi1 - phi0) * j / seg)) + az * h
                      for j in range(cols)])
    return rings


def surf_normal(fn, a, b, center=V(0, 0, 0.3), d=1e-3):
    P = fn(a, b)
    n = (fn(a + d, b) - fn(a - d, b)).cross(fn(a, b + d) - fn(a, b - d)).normalized()
    return P, (n if n.dot(P - center) > 0 else -n)


class MB:
    """Mesh builder: accumulates lofted ring-stacks into one bmesh/object."""
    def __init__(self):
        self.bm = bmesh.new()

    def loft(self, rings, closed=True, ring_mats=None, xf=None):
        rows = []
        for ring in rings:
            pts = [xf @ p for p in ring] if xf else list(ring)
            c = sum(pts, V()) / len(pts)
            if all((p - c).length < 1e-6 for p in pts):
                rows.append([self.bm.verts.new(c)])          # pole vertex
            else:
                rows.append([self.bm.verts.new(p) for p in pts])
        for i in range(len(rows) - 1):
            a, b = rows[i], rows[i + 1]
            n = max(len(a), len(b))
            if n == 1:
                continue
            for j in range(n if closed else n - 1):
                j2 = (j + 1) % n
                vs = ([a[0], b[j2], b[j]] if len(a) == 1 else
                      [a[j], a[j2], b[0]] if len(b) == 1 else [a[j], a[j2], b[j2], b[j]])
                try:
                    f = self.bm.faces.new(vs)
                    f.material_index = ring_mats[i] if ring_mats else 0
                except ValueError:
                    pass
        return self

    def finish(self, name, mats, parent=None, ref=None, smooth=True, solid=None,
               solid_off=-1, mat_off=0, sub=0, flip=False, loc=V(0, 0, 0)):
        bm = self.bm
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        if ref is None:
            vs = [v.co for v in bm.verts]
            ref = sum(vs, V()) / len(vs)
        score = sum(f.normal.dot(f.calc_center_median() - ref) * f.calc_area() for f in bm.faces)
        if (score < 0) != flip:
            bmesh.ops.reverse_faces(bm, faces=bm.faces)
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me); bm.free()
        for p in me.polygons:
            p.use_smooth = smooth
        for m in mats:
            me.materials.append(m)
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        ob.location = loc
        if solid:
            s = ob.modifiers.new("Thick", "SOLIDIFY")
            s.thickness, s.offset, s.material_offset = solid, solid_off, mat_off
        if sub:
            s = ob.modifiers.new("Smooth", "SUBSURF")
            s.levels = s.render_levels = sub
        if parent:
            ob.parent = parent
        return ob


def tube_curve(name, pts, radius, mat, parent, cyclic=False, res=3):
    """Poly-curve with circular bevel = swept tube (rods, ribs, star outlines)."""
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"; cu.bevel_depth = radius; cu.bevel_resolution = res
    cu.use_fill_caps = True
    sp = cu.splines.new("POLY"); sp.points.add(len(pts) - 1)
    for p, q in zip(sp.points, pts):
        p.co = (q.x, q.y, q.z, 1)
    sp.use_cyclic_u = cyclic
    ob = bpy.data.objects.new(name, cu)
    bpy.context.scene.collection.objects.link(ob)
    cu.materials.append(mat); ob.parent = parent
    return ob

# =============================================================================
# CRANIUM SURFACE FUNCTION  (shared by cranium, eyepatch, eye socket)
# =============================================================================
def head_f(t):
    """Radius profile: rounded dome above t=.45, softly narrowing toward the lip."""
    if t >= 0.45:
        return sqrt(max(1 - ((t - 0.45) / 0.55) ** 2, 0.0))
    return 1 - 0.30 * ((0.45 - t) / 0.45) ** 2


def head_pt(theta, t, dent=True):
    c = CFG
    z = c["z_bot"] + (c["z_top"] - c["z_bot"]) * t
    f = head_f(t)
    rx, ry = c["rx"] * f, c["ry"] * f
    ry *= 1 + 0.07 * exp(-((t - 0.66) / 0.08) ** 2) * max(cos(theta), 0)   # brow ridge
    p = V(rx * sin(theta), -ry * cos(theta), z)
    if dent:                                                                # eye socket
        g = exp(-(((theta - c["eye_theta"]) / 0.36) ** 2 + ((t - c["eye_t"]) / 0.15) ** 2))
        h = V(p.x, p.y, 0)
        if h.length > 1e-6:
            p -= h.normalized() * 0.11 * g
    return p

# =============================================================================
# COMPONENT BUILDERS
# =============================================================================
def build_cranium(M, root):
    """Multi-section loft of elliptical rings, dented for the eye socket; dark roof cap."""
    c = CFG
    rings = [[V(0, 0, c["z_bot"])] * 2]                      # degenerate -> bottom cap fan
    for i in range(c["rows"] + 1):
        t = i / c["rows"]
        rings.append([head_pt(2 * pi * j / c["ring_seg"], t) for j in range(c["ring_seg"])])
    mats = [1] + [0] * c["rows"]
    mb = MB().loft(rings, ring_mats=mats)
    return mb.finish("Cranium", [M["olive"], M["mouth"]], root, ref=V(0, 0, 0.3), sub=1)


def muzzle_ring(s, theta, n=1.0):
    c = CFG
    g = sqrt(max(1 - s ** 2.5, 0.0))
    cy = c["muzzle_cy"] + 0.25 * s ** 2
    z = c["lip_z"] + 0.88 * s
    return V(c["muzzle_rx"] * g * sin(theta), cy - c["muzzle_ry"] * g * cos(theta), z)


def build_muzzle_nose_and_dots(M, root):
    """Tapered muzzle loft + lathe-turned nose + dome whisker dots projected onto the muzzle."""
    c = CFG
    seg = 72
    rings = [[V(0, c["muzzle_cy"], c["lip_z"])] * 2]
    rings += [[muzzle_ring(i / 28, 2 * pi * j / seg) for j in range(seg)] for i in range(29)]
    mz = MB().loft(rings, ring_mats=[1] + [0] * 28)
    mz.finish("Muzzle", [M["olive"], M["mouth"]], root, ref=V(0, -0.3, 0), sub=1)

    # nose: lathe profile, flattened, pointing forward-up from the snout front
    P, n = surf_normal(lambda s, th: muzzle_ring(s, th), 0.30, 0.0, center=V(0, -0.3, -0.2))
    fr = frame(V(0, -1, 0.45))
    prof = [(0.0, 0.13), (0.07, 0.125), (0.14, 0.09), (0.19, 0.03), (0.2, -0.04), (0.14, -0.09), (0.0, -0.11)]
    nose = MB().loft(lathe(prof, 36, P + V(0, 0.02, 0.03), fr, sx=1.25, sy=0.82))
    nose.finish("Nose", [M["nose"]], root, sub=1)

    # whisker dots: small domed lathes aligned to local surface normal
    dots = MB()
    dprof = [(0.0, 0.022), (0.02, 0.018), (0.034, 0.004), (0.036, -0.02)]
    layout = [(0.16, 40), (0.16, 62), (0.30, 52), (0.30, 74), (0.07, 66)]
    for s, deg in layout:
        for sgn in (-1, 1):
            Pd, Nd = surf_normal(lambda a, b: muzzle_ring(a, b), s, sgn * radians(deg),
                                 center=V(0, -0.3, -0.2))
            dots.loft(lathe(dprof, 12, Pd, frame(Nd)))
    dots.finish("WhiskerDots", [M["nose"]], root)


def build_jaw_and_mouth(M, root):
    """Hinged lower jaw: bowl loft (outer olive / inner dark via solidify) + mechanical ribs."""
    c = CFG
    H = c["jaw_hinge"]
    hinge = bpy.data.objects.new("JawHinge", None)
    bpy.context.scene.collection.objects.link(hinge)
    hinge.location = H; hinge.parent = root
    hinge.rotation_euler = (radians(c["jaw_open"]), 0, 0)
    seg, rows = 72, 26
    rings = []
    for i in range(rows + 1):
        u = i / rows
        g = sqrt(max(1 - u ** 2.6, 0.0))
        cy = c["muzzle_cy"] + 0.12 * u
        z = c["lip_z"] - 0.02 - c["jaw_depth"] * u
        ring = [V(0.79 * g * sin(2 * pi * j / seg), cy - 1.02 * g * cos(2 * pi * j / seg), z) - H
                for j in range(seg)]
        rings.append(ring)
    jaw = MB().loft(rings)
    ob = jaw.finish("Jaw", [M["olive"], M["mouth"]], hinge, ref=V(0, -0.4, -0.5) - H,
                    solid=0.07, solid_off=-1, mat_off=1, sub=1)
    # inner mechanical ribs (swept tubes across the back of the mouth)
    for k in range(5):
        z = c["lip_z"] - 0.12 - 0.1 * k
        pts = [V(0.55 * sin(a), -0.15 - 0.5 * cos(a) + 0.35, z) - H
               for a in [radians(-100 + 200 * i / 24) for i in range(25)]]
        pts = [V(0.62 * sin(a), 0.05 + 0.55 * cos(a) - 0.0, z) - H
               for a in [radians(-95 + 190 * i / 24) for i in range(25)]]
        tube_curve("Rib%d" % k, pts, 0.028, M["metal"], hinge)
    return hinge


def tooth_rings(base, d, tang, length, R, seg=10):
    fr = (tang.normalized(), d.cross(tang).normalized(), d.normalized())
    prof = [(R * 0.92, -0.07), (R, 0.0)]
    for i in range(1, 8):
        t = i / 7
        prof.append((R * (1 - t ** 1.7) ** 0.6 * (1 - 0.25 * t), length * t))
    return lathe(prof, seg, base, fr, sx=1.0, sy=0.72)


def build_teeth(M, root, hinge):
    """Dense, graded teeth on curved upper/lower arcs; canines enlarged and slightly curved."""
    c = CFG
    H = c["jaw_hinge"]

    def arc(n, z, scale, cy, rx, ry, span):
        out = []
        for i in range(n):
            a = radians(-span + 2 * span * i / (n - 1))
            p = V(rx * scale * sin(a), cy - ry * scale * cos(a), z)
            tang = V(cos(a) * rx, sin(a) * ry, 0).normalized()
            out.append((a, p, tang))
        return out

    def size(a, base, canine):
        d = abs(abs(a) - radians(36))
        k = exp(-(d / 0.13) ** 2)
        taper = 1 - 0.35 * (abs(a) / radians(80)) ** 2
        return (base + (canine - base) * k) * taper

    up = MB()
    for a, p, tang in arc(c["n_up"], c["lip_z"] + 0.02, 0.93, c["muzzle_cy"], c["muzzle_rx"], c["muzzle_ry"], 80):
        L = size(a, 0.17, 0.28)
        inward = -V(sin(a), -cos(a), 0) * 0.10 * (L / 0.28)       # slight inward curl
        d = (V(0, 0, -1) + inward).normalized()
        up.loft(tooth_rings(p, d, tang, L, 0.052 + 0.012 * exp(-((abs(a) - 0.63) / 0.15) ** 2)))
    up.finish("UpperTeeth", [M["tooth"]], root)

    low = MB()
    for a, p, tang in arc(c["n_low"], c["lip_z"] - 0.01, 0.93, c["muzzle_cy"] + 0.0, 0.79, 1.02, 78):
        L = size(a, 0.14, 0.24)
        inward = -V(sin(a), -cos(a), 0) * 0.10 * (L / 0.24)
        d = (V(0, 0, 1) + inward).normalized()
        low.loft(tooth_rings(p - H, d, tang, L, 0.05))
    low.finish("LowerTeeth", [M["tooth"]], hinge)


def build_eyepatch(M, root):
    """Fabric band: surface-projected strip lifted off the cranium, solidified; star outlines
    are swept tubes laid on its surface."""
    c = CFG
    (ta, tb), (ca, cb) = (c["band_a"][0], c["band_b"][0]), (c["band_a"][1], c["band_b"][1])
    NS, NW = 40, 8
    ctr = V(0, 0, 0.3)

    def band_pt(s, w, lift):                              # s,w in [-1,1]
        u = (s + 1) / 2
        th = ta + (tb - ta) * u
        tc = ca + (cb - ca) * u + 0.035 * sin(pi * u)    # gentle arc
        hw = c["band_hw"] * (1 - 0.55 * abs(s) ** 3.2) * (1 + 0.15 * sin(pi * u))
        fn = lambda a, b: head_pt(a, b, dent=False)
        P, N = surf_normal(fn, th, tc + hw * w, center=ctr)
        return P + N * (c["band_off"] + lift), N, th, tc

    rings = [[band_pt(-1 + 2 * i / NS, -1 + 2 * j / NW, 0)[0] for j in range(NW + 1)] for i in range(NS + 1)]
    mb = MB().loft(rings, closed=False)
    mb.finish("Eyepatch", [M["purple"]], root, ref=ctr, solid=0.03, solid_off=1, sub=1)

    random.seed(4)
    spots = [(-0.8, .2, .045), (-0.55, -.2, .055), (-0.3, .2, .06), (-0.05, -.2, .055),
             (0.2, .2, .06), (0.45, -.2, .055), (0.68, .2, .05), (0.86, -.1, .04)]
    for k, (s, w, sz) in enumerate(spots):
        P, N, th, tc = band_pt(s, w, 0.068)
        P2 = band_pt(s + 0.02, w, 0.068)[0]
        tx = (P2 - P); tx = (tx - N * tx.dot(N)).normalized(); ty = N.cross(tx)
        rot = random.uniform(0, 1.2)
        pts = [P + tx * ((sz if i % 2 == 0 else sz * 0.42) * cos(rot + i * pi / 5))
               + ty * ((sz if i % 2 == 0 else sz * 0.42) * sin(rot + i * pi / 5)) for i in range(10)]
        tube_curve("Star%d" % k, pts, 0.009, M["star"], root, cyclic=True, res=2)


def build_eye_and_lid(M, root):
    """Lathe-turned eyeball + iris/pupil discs seated in the cranium dent, framed by
    partial-lathe upper brow-lid and lower lid shells and a swept socket rim."""
    c = CFG
    th, t, R = c["eye_theta"], c["eye_t"], c["eye_R"]
    P, N = surf_normal(lambda a, b: head_pt(a, b, dent=False), th, t, center=V(0, 0, 0.3))
    gaze = (N + V(-0.28, -0.22, -0.05)).normalized()          # look slightly toward viewer
    fr = frame(gaze)
    C = P - N * 0.04
    ball = [(R * sin(a), R * cos(a)) for a in [pi * i / 28 for i in range(29)]]
    MB().loft(lathe(ball, 40, C, fr)).finish("Eyeball", [M["sclera"]], root, sub=1)
    # iris + pupil as thin domed caps lying on the sphere
    def cap(r0, r1, off, rr=R):
        pr = [(0.0, rr + off)] + [(rr * sin(a), rr * cos(a) + off)
                                  for a in [r1 * i / 10 for i in range(1, 11)]]
        return pr
    MB().loft(lathe(cap(0, 0.50, 0.004), 40, C, fr)).finish("Iris", [M["iris"]], root, sub=1)
    MB().loft(lathe(cap(0, 0.22, 0.008), 32, C, fr)).finish("Pupil", [M["pupil"]], root)
    # upper lid / brow overhang and lower lid (partial lathes about the gaze axis)
    Rl = R + 0.035
    up_prof = [(Rl * sin(a), Rl * cos(a)) for a in [radians(52 + 62 * i / 10) for i in range(11)]]
    MB().loft(lathe(up_prof, 28, C, fr, sx=1.04, phi0=radians(-4), phi1=radians(184)), closed=False) \
        .finish("UpperLid", [M["olive"]], root, ref=C, solid=0.045, solid_off=1, sub=1)
    lo_prof = [(Rl * sin(a), Rl * cos(a)) for a in [radians(66 + 46 * i / 8) for i in range(9)]]
    MB().loft(lathe(lo_prof, 24, C, fr, phi0=radians(200), phi1=radians(340)), closed=False) \
        .finish("LowerLid", [M["olive"]], root, ref=C, solid=0.035, solid_off=1, sub=1)
    # swept socket rim (torus-like loft) blending lids into the head
    rim = []
    for i in range(48):
        a = 2 * pi * i / 48
        ctrp = C + fr[0] * (Rl * 0.98 * sin(radians(78)) * 1.04 * cos(a)) + fr[1] * (Rl * 0.98 * sin(radians(78)) * sin(a)) \
            + fr[2] * (Rl * cos(radians(78)))
        rim.append((ctrp, (ctrp - (C + fr[2] * Rl * cos(radians(78)))).normalized()))
    rr = []
    for ctrp, out in rim:
        rr.append([ctrp + (out * cos(b) + fr[2] * sin(b)) * 0.05 for b in [2 * pi * k / 10 for k in range(10)]])
    rr.append(rr[0])
    MB().loft(rr, closed=True).finish("SocketRim", [M["olive"]], root, ref=C, sub=1)


def build_cheek_tufts(M, root):
    """Spline-swept tufts: flattened elliptical sections with width/thickness profiles,
    flaring outward then curling down and back; a second smaller strand underneath."""
    c = CFG
    strands = [
        ([V(0.45, -0.15, -0.10), V(0.95, -0.34, -0.14), V(1.35, -0.36, -0.36), V(1.55, -0.26, -0.80)], 0.40, 0.15),
        ([V(0.45, -0.15, -0.38), V(0.90, -0.30, -0.52), V(1.20, -0.26, -0.86), V(1.30, -0.14, -1.22)], 0.28, 0.11),
    ]
    N, S = c["sweep_n"], c["sweep_ring"]
    for si, (path, W, T) in enumerate(strands):
        for sgn in (1, -1):
            pts = spline([V(p.x * sgn, p.y, p.z) for p in path], N)
            rings = []
            for k, p in enumerate(pts):
                t = k / (N - 1)
                Tn = (pts[min(k + 1, N - 1)] - pts[max(k - 1, 0)]).normalized()
                B = (V(0, 0, 1) - Tn * Tn.z).normalized()
                Nn = Tn.cross(B)
                w = W * (1 - t ** 1.35) ** 0.7 * (1 + 0.07 * sin(t * 13 + si))
                th = T * (1 - t ** 1.2) ** 0.8
                rings.append([p + B * (w * cos(a)) + Nn * (th * sin(a))
                              for a in [2 * pi * j / S for j in range(S)]])
            MB().loft(rings).finish("Tuft%d%s" % (si, "R" if sgn > 0 else "L"),
                                    [M["olive"]], root, ref=pts[0], sub=1)


def build_ears_and_hinges(M, root):
    """Leaf-shaped ears: polar-parameterised front dish (raised rim, recessed dark pad) joined to a
    domed back shell; thin rods + collar rings hinge them to the cranium."""
    c = CFG
    W, H = c["ear_W"], c["ear_H"]
    NA, NR = 60, 14

    def leaf(r, a, y):
        u, v = r * cos(a), r * sin(a)
        return V(u * W * (1 + 0.12 * v), y, H + v * H)

    def fd(r):
        return 0.065 * exp(-((r - 0.9) / 0.09) ** 2) - 0.03 * max(1 - (r / 0.82) ** 2, 0)

    rings, mats = [[leaf(0, 0, -fd(0))] * 2], []
    for i in range(1, NR + 1):
        r = i / NR
        rings.append([leaf(r, 2 * pi * j / NA, -fd(r)) for j in range(NA)])
        mats.append(1 if (i - 0.5) / NR < 0.8 else 0)
    mats.insert(0, 1)
    for i in range(NR - 1, -1, -1):
        r = i / NR
        rings.append([leaf(r, 2 * pi * j / NA, 0.15 * sqrt(max(1 - r * r, 0)) ** 1.2) for j in range(NA)])
        mats.append(0)
    mats = mats[:len(rings) - 1]
    for sgn in (1, -1):
        base = V(c["ear_base"].x * sgn, c["ear_base"].y, c["ear_base"].z)
        R = (Matrix.Rotation(radians(c["ear_back"]), 4, "X") @ Matrix.Rotation(radians(c["ear_roll"] * sgn), 4, "Y"))
        xf = Matrix.Translation(base) @ R
        MB().loft(rings, ring_mats=mats, xf=xf).finish(
            "Ear%s" % ("R" if sgn > 0 else "L"), [M["olive"], M["olive_dark"]], root,
            ref=xf @ V(0, 0, H), sub=1)
        up = R @ V(0, 0, 1)
        for off in (-0.13, 0.13):
            side = R @ V(off, 0, 0)
            a = base + side - up * 0.30 + V(-0.05 * sgn, 0.0, 0)
            b = base + side + up * 0.34
            tube_curve("Rod", [a, b], 0.024, M["rod"], root)
        prof = [(0.17, -0.04), (0.19, 0.0), (0.19, 0.045), (0.15, 0.06), (0.0, 0.065)]
        MB().loft(lathe(prof, 28, base - up * 0.02, frame(up), sy=0.55)).finish(
            "Collar", [M["rod"]], root, sub=1)


def assemble_scene(render_path=None):
    c = CFG
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    M = build_materials()
    root = bpy.data.objects.new("HeadRoot", None)
    sc.collection.objects.link(root)
    root.rotation_euler = tuple(radians(a) for a in c["pose"])

    build_cranium(M, root)
    build_muzzle_nose_and_dots(M, root)
    build_eyepatch(M, root)
    build_eye_and_lid(M, root)
    build_cheek_tufts(M, root)
    hinge = build_jaw_and_mouth(M, root)
    build_teeth(M, root, hinge)
    build_ears_and_hinges(M, root)

    # camera
    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
    sc.collection.objects.link(cam); sc.camera = cam
    cam.data.lens = c["cam_lens"]
    cam.location = c["look_at"] + V(0, -c["cam_dist"], 0)
    cam.rotation_euler = (radians(90), 0, 0)
    # lights: soft key, fill, rim
    for nm, loc, e, size in (("Key", (-5, -8, 7), 900, 6), ("Fill", (6, -7, 1), 300, 8), ("Rim", (0, 6, 6), 500, 6)):
        ld = bpy.data.lights.new(nm, "AREA"); ld.energy = e; ld.size = size
        lo = bpy.data.objects.new(nm, ld); sc.collection.objects.link(lo); lo.location = loc
        d = V(0, 0, 0.2) - V(*loc)
        lo.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    # white studio background
    sc.world = bpy.data.worlds.new("W"); sc.world.use_nodes = True
    bg = sc.world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (1, 1, 1, 1); bg.inputs["Strength"].default_value = 1.0
    sc.render.engine = "CYCLES"
    sc.cycles.samples = c["samples"]; sc.cycles.use_denoising = True
    sc.view_settings.view_transform = "Standard"
    sc.render.resolution_x, sc.render.resolution_y = c["res"]
    sc.render.resolution_percentage = 100
    if render_path:
        sc.render.filepath = render_path
        bpy.ops.render.render(write_still=True)
    return sc


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    out = argv[argv.index("--render") + 1] if "--render" in argv else None
    assemble_scene(out)
