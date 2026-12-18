import bpy; bpy.ops.wm.read_factory_settings(use_empty=True)
"""
Vintage golden pirate-fox animatronic -- HEAD + JAW only (v1).

PHASE 1 - PLAN (summary)
  Silhouette: domed cranium ~1.56w x 1.40d x 1.24h centred (0,0,.20); lower-skull / cheek mass fills
  the jaw line; face ellipsoid pushes the eye plane forward to y~-0.82; tapered muzzle y -0.4..-1.37
  with a flat underside at z=-0.25; swept-back cheek wedges at +-1.25 / +-1.08 (30 deg back);
  ears tilted 28 deg out on gunmetal hinge rods; jaw hinge pivot (0,-0.30,-0.34), opened 24 deg.
  Modelling: every organic part is a bmesh edge-loop loft (superellipse rings) or ellipsoid, then a
  Subdivision Surface (L2) modifier is baked; hard parts (nose, eyelid, brackets) get Bevel+Subsurf.
  Pocketed ear cavities use an exact Boolean. Symmetry is built by evaluating each side with the
  sign s=+-1 (equivalent to an X-mirror, but lets the final objects stay single clean meshes).
  The final Head/Jaw carry a Weighted Normal modifier. Overlapping shells are joined (welded by
  interpenetration) so nothing floats.
  Axes: +X = character left (viewer right), -X = character right, -Y = forward, +Z = up.
"""
import bmesh, math, os
from mathutils import Vector as V, Matrix as M
from mathutils.bvhtree import BVHTree

OUT = os.environ.get('FOX_OUT', os.path.dirname(os.path.abspath(__file__)))
RES = int(os.environ.get('FOX_RES', 1200))
SAMPLES = int(os.environ.get('FOX_SAMPLES', 160))
sc = bpy.context.scene
COL = sc.collection

# ----------------------------------------------------------------------------- materials
def hexc(h):
    h = h.lstrip('#'); c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    f = lambda v: v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    return (f(c[0]), f(c[1]), f(c[2]), 1.0)

def _base(name):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial'); bs = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(bs.outputs['BSDF'], out.inputs['Surface'])
    return m, nt, bs

def _objcoord(nt):
    return nt.nodes.new('ShaderNodeTexCoord').outputs['Object']

def _bump(nt, bs, scale, strength, detail=2.0):
    nz = nt.nodes.new('ShaderNodeTexNoise'); nz.inputs['Scale'].default_value = scale
    nz.inputs['Detail'].default_value = detail
    nt.links.new(_objcoord(nt), nz.inputs['Vector'])
    bp = nt.nodes.new('ShaderNodeBump'); bp.inputs['Strength'].default_value = strength
    nt.links.new(nz.outputs['Fac'], bp.inputs['Height'])
    nt.links.new(bp.outputs['Normal'], bs.inputs['Normal'])

def solid(name, h, rough, metal=0.0, bump=None):
    m, nt, bs = _base(name); I = bs.inputs
    I['Base Color'].default_value = hexc(h); I['Roughness'].default_value = rough
    I['Metallic'].default_value = metal
    if bump: _bump(nt, bs, *bump)
    return m

def plush(name, stops):
    """Mottled vintage plush: Object-coord fractal noise -> ColorRamp x AO, matte, sheen, felt bump."""
    m, nt, bs = _base(name); I = bs.inputs; N = nt.nodes; L = nt.links
    nz = N.new('ShaderNodeTexNoise'); nz.noise_dimensions = '3D'
    nz.inputs['Scale'].default_value = 6.5; nz.inputs['Detail'].default_value = 14.0
    nz.inputs['Roughness'].default_value = 0.72; nz.inputs['Distortion'].default_value = 0.35
    L.new(_objcoord(nt), nz.inputs['Vector'])
    cr = N.new('ShaderNodeValToRGB'); e = cr.color_ramp.elements
    e[0].position, e[0].color = stops[0][0], hexc(stops[0][1])
    e[1].position, e[1].color = stops[1][0], hexc(stops[1][1])
    for pos, col in stops[2:]:
        el = e.new(pos); el.color = hexc(col)
    L.new(nz.outputs['Fac'], cr.inputs['Fac'])
    ao = N.new('ShaderNodeAmbientOcclusion'); ao.inputs['Distance'].default_value = 0.4
    mx = N.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.blend_type = 'MULTIPLY'
    mx.inputs[0].default_value = 1.0
    L.new(cr.outputs['Color'], mx.inputs[6]); L.new(ao.outputs['AO'], mx.inputs[7])
    L.new(mx.outputs[2], I['Base Color'])
    I['Metallic'].default_value = 0.0; I['Roughness'].default_value = 0.88
    I['Sheen Weight'].default_value = 0.75; I['Sheen Roughness'].default_value = 0.45
    _bump(nt, bs, 450.0, 0.18, 2.0)
    return m

MAT = dict(
    plush=plush('Plush_Aged', [(0.28, '#452909'), (0.50, '#8C5E14'), (0.72, '#C4841D')]),
    pale=plush('Plush_PaleGold', [(0.25, '#A8812C'), (0.50, '#C99D38'), (0.75, '#DFB244')]),
    mustard=plush('Plush_Lid', [(0.25, '#8C5E14'), (0.55, '#C4841D'), (0.80, '#D4962A')]),
    nose=solid('Nose_Black', '#060608', 0.15),
    steel=solid('Gunmetal', '#1E2228', 0.35, 0.90),
    patch=solid('Eyepatch_Purple', '#4E1D63', 0.65, 0.0, (60.0, 0.25, 6.0)),
    socket=solid('Socket_Black', '#08080A', 0.9),
    iris=solid('Iris', '#ECE7C8', 0.3),
    pupil=solid('Pupil', '#000000', 0.2),
    tooth=solid('Teeth_Ivory', '#D8D0BE', 0.35),
)

# ----------------------------------------------------------------------------- geometry helpers
def ring_pts(a, b, p, n):
    out = []
    for i in range(n):
        t = 2 * math.pi * i / n; c, s = math.cos(t), math.sin(t)
        out.append((math.copysign(abs(c) ** (2 / p), c) * a, math.copysign(abs(s) ** (2 / p), s) * b))
    return out

def tube(bm, C, A, B, ra, rb, p=2.0, n=24, mat=0):
    """Edge-loop loft: superellipse rings (axes A,B) at centres C; fan caps at both ends."""
    rings = []
    for c, a, b, x, y in zip(C, A, B, ra, rb):
        rings.append([bm.verts.new(c + a * u + b * v) for u, v in ring_pts(max(x, 1e-3), max(y, 1e-3), p, n)])
    for r0, r1 in zip(rings, rings[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((r0[i], r0[j], r1[j], r1[i])).material_index = mat
    for r, c in ((rings[0], C[0]), (rings[-1], C[-1])):
        cv = bm.verts.new(c)
        for i in range(n):
            bm.faces.new((r[i], r[(i + 1) % n], cv)).material_index = mat

def ell(bm, c, r, mat=0, u=32, v=16):
    ret = bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=1.0,
                                    matrix=M.Translation(V(c)) @ M.Diagonal(V((*r, 1.0))))
    for vt in ret['verts']:
        for f in vt.link_faces: f.material_index = mat
    return ret

def cyl(bm, p0, p1, r, mat=0, n=16):
    p0, p1 = V(p0), V(p1); d = (p1 - p0).normalized()
    a = d.cross(V((0, 0, 1)))
    if a.length < 1e-3: a = d.cross(V((1, 0, 0)))
    a.normalize(); b = d.cross(a).normalized()
    tube(bm, [p0, p1], [a, a], [b, b], [r, r], [r, r], 2.0, n, mat)

def torus(bm, c, R, r, mat=0, nu=40, nv=12):
    c = V(c); vs = []
    for i in range(nu):
        ph = 2 * math.pi * i / nu; ctr = c + V((R * math.cos(ph), 0, R * math.sin(ph)))
        rad = V((math.cos(ph), 0, math.sin(ph)))
        vs.append([bm.verts.new(ctr + rad * r * math.cos(t) + V((0, 1, 0)) * r * math.sin(t))
                   for t in (2 * math.pi * j / nv for j in range(nv))])
    for i in range(nu):
        for j in range(nv):
            bm.faces.new((vs[i][j], vs[(i + 1) % nu][j], vs[(i + 1) % nu][(j + 1) % nv], vs[i][(j + 1) % nv])).material_index = mat

def interp(y, tab):
    for (y0, *a), (y1, *b) in zip(tab, tab[1:]):
        if y1 <= y <= y0:
            t = (y0 - y) / (y0 - y1); return [p + (q - p) * t for p, q in zip(a, b)]
    return list(tab[-1][1:])

def bake(ob):
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data; ob.modifiers.clear(); ob.data = me; bpy.data.meshes.remove(old)

def mk(name, bm, mats, mods=(), xform=None):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    for m in mats: me.materials.append(MAT[m] if isinstance(m, str) else m)
    ob = bpy.data.objects.new(name, me); COL.objects.link(ob)
    for kind, kw in mods:
        md = ob.modifiers.new(kind.title(), kind)
        for k, v in kw.items(): setattr(md, k, v)
    if mods: bake(ob)
    if xform is not None: ob.data.transform(xform)
    for p in ob.data.polygons: p.use_smooth = True
    return ob

SUB = ('SUBSURF', dict(levels=2, render_levels=2))
BEV = lambda w, seg=3: ('BEVEL', dict(width=w, segments=seg, limit_method='ANGLE', angle_limit=math.radians(35)))

HEAD, JAW = [], []
PIV = V((0, -0.30, -0.34))
JROT = M.Translation(PIV) @ M.Rotation(math.radians(24), 4, 'X') @ M.Translation(-PIV)
X, Y, Z = V((1, 0, 0)), V((0, 1, 0)), V((0, 0, 1))

# ----------------------------------------------------------------------------- base skin
MUZ = [(-0.40, .52, .20), (-0.70, .46, .18), (-1.00, .38, .16), (-1.20, .32, .14), (-1.31, .26, .115), (-1.37, .14, .07)]
JAWT = [(-0.32, .34, .085), (-0.55, .36, .085), (-0.85, .33, .08), (-1.10, .27, .075), (-1.25, .20, .065), (-1.31, .12, .04)]

bm = bmesh.new()
ell(bm, (0, 0, 0.20), (0.78, 0.70, 0.62), 0, 40, 20)                     # domed cranium
ell(bm, (0, -0.45, 0.12), (0.62, 0.45, 0.38), 0, 32, 16)                 # face plane (eyes/brow)
ell(bm, (0, 0.05, -0.10), (0.70, 0.55, 0.34), 0, 32, 16)                 # cheek / lower skull
tube(bm, [V((0, y, -0.25 + rz)) for y, rx, rz in MUZ], [X] * len(MUZ), [Z] * len(MUZ),
     [m[1] for m in MUZ], [m[2] for m in MUZ], 3.0, 28, 1)               # tapered pale muzzle, flat underside
skinA = mk('skinA', bm, ['plush', 'pale'], [SUB])

# BVH of the base skin for surface-projected parts (brow, strap)
bmq = bmesh.new(); bmq.from_mesh(skinA.data); bvh = BVHTree.FromBMesh(bmq); bmq.free()
CEN = V((0, -0.1, 0.15))
def proj(p):
    d = (p - CEN).normalized()
    hit, n, _, _ = bvh.ray_cast(CEN + d * 4, -d)
    return hit, n

def surf_path(anchors, count, offset):
    a0, a1, a2 = [V(a) for a in anchors]; pts = []
    for i in range(count):
        t = i / (count - 1)
        p = (1 - t) ** 2 * a0 + 2 * t * (1 - t) * a1 + t * t * a2
        h, n = proj(p); pts.append((h + n * offset, n))
    C = [p for p, _ in pts]; out = []
    for i, (c, n) in enumerate(pts):
        T = (C[min(i + 1, count - 1)] - C[max(i - 1, 0)]).normalized()
        a = T.cross(n).normalized(); out.append((c, a, n))
    return out

# ----------------------------------------------------------------------------- brow + cheek tufts
bm = bmesh.new()
for s in (1, -1):
    fr = surf_path([(s * 0.62, -0.45, 0.50), (s * 0.30, -0.78, 0.45), (s * 0.04, -0.88, 0.33)], 16, 0.01)
    n = len(fr)
    tube(bm, [f[0] for f in fr], [f[1] for f in fr], [f[2] for f in fr],
         [0.085 * (0.35 + 0.65 * min(1, i / (n - 1) * 4)) for i in range(n)],
         [0.075 * (0.35 + 0.65 * min(1, i / (n - 1) * 4)) for i in range(n)], 2.4, 20)
    for z0, h0, x0, xe in ((-0.10, 0.17, 0.30, 1.25), (-0.28, 0.12, 0.36, 1.08)):     # swept-back wedges
        d = V((s * math.cos(math.radians(30)), math.sin(math.radians(30)), 0))
        L_ = (xe - x0) / math.cos(math.radians(30)); st = V((s * x0, -0.48 if z0 > -0.2 else -0.40, z0))
        cnt = 14; C = [st + d * (L_ * i / (cnt - 1)) for i in range(cnt)]
        tt = [i / (cnt - 1) for i in range(cnt)]
        hv = V((-d.y, d.x, 0)).normalized()
        tube(bm, C, [hv] * cnt, [Z] * cnt, [0.13 * (1 - t) ** 0.6 + 0.004 for t in tt],
             [h0 * 1.25 * (1 - t) ** 0.6 + 0.004 for t in tt], 2.6, 20)
skinB = mk('skinB', bm, ['plush'], [SUB]); HEAD += [skinA, skinB]

# ----------------------------------------------------------------------------- ears + hinge rods
def leaf(bm, W, Ln, T, mat, yoff=0.0, zoff=0.0, rings=22, n=20):
    C = []; ra = []; rb = []
    for i in range(rings):
        t = i / (rings - 1) * 0.985
        w = W * (1 - t) ** 0.75 * (0.62 + 0.38 * min(1, t * 4)) * (1 + 0.3 * math.sin(math.pi * t ** 0.7))
        C.append(V((0, yoff, zoff + Ln * t))); ra.append(max(w, 0.004)); rb.append(max(T * w / W, 0.004))
    tube(bm, C, [X] * rings, [Y] * rings, ra, rb, 2.4, n, mat)

def single(name, fn, mats, mods=()):
    b = bmesh.new(); fn(b); return mk(name, b, mats, mods)

for s in (1, -1):
    outer = single('earO', lambda b: leaf(b, .19, .66, .06, 0), ['plush'], [SUB])
    cutter = single('earC', lambda b: leaf(b, .115, .47, .05, 0, yoff=-.06, zoff=.13), ['plush'], [SUB])
    md = outer.modifiers.new('cut', 'BOOLEAN'); md.object = cutter; md.operation = 'DIFFERENCE'; md.solver = 'EXACT'
    bake(outer); bpy.data.objects.remove(cutter)
    inner = single('earI', lambda b: leaf(b, .108, .45, .03, 0, yoff=0.0, zoff=.135), ['pale'], [SUB])
    piv = V((s * 0.46, 0, 0.87)); Mx = M.Translation(piv) @ M.Rotation(math.radians(28 * s), 4, 'Y')
    for o in (outer, inner): o.data.transform(Mx); HEAD.append(o)
    b = bmesh.new()
    cyl(b, (s * 0.42, 0, 0.60), (s * 0.46, 0, 0.88), 0.055, 0)               # vertical hinge rod into skull
    cyl(b, piv + V((0, -0.13, 0)), piv + V((0, 0.13, 0)), 0.052, 0)          # hinge barrel through ear base
    cyl(b, (s * 0.38, -0.22, 0.00), (s * 0.38, -0.30, -0.34), 0.04, 0)       # inner jaw-mount bracket
    HEAD.append(mk('rods%d' % s, b, ['steel']))
b = bmesh.new(); cyl(b, (-0.46, *PIV[1:]), (0.46, *PIV[1:]), 0.05, 0, 20)     # jaw hinge pin
HEAD.append(mk('pin', b, ['steel']))

# ----------------------------------------------------------------------------- nose
b = bmesh.new()
bt = [b.verts.new((x, y, -0.13)) for x, y in ((-0.13, -1.37), (0.13, -1.37), (0, -1.14))]
tp = [b.verts.new((x, y, 0.10)) for x, y in ((-0.13, -1.37), (0.13, -1.37), (0, -1.14))]
b.faces.new(bt); b.faces.new(tp)
for i in range(3):
    j = (i + 1) % 3; b.faces.new((bt[i], bt[j], tp[j], tp[i]))
HEAD.append(mk('nose', b, ['nose'], [BEV(0.045, 4), SUB]))

# ----------------------------------------------------------------------------- eyepatch (character right, -X) + strap
b = bmesh.new(); ell(b, (-0.34, -0.80, 0.18), (0.235, 0.07, 0.19), 0, 32, 16)
HEAD.append(mk('patch', b, ['patch']))
fr = surf_path([(-0.50, -0.80, 0.32), (-0.64, -0.55, 0.58), (-0.46, -0.05, 0.74)], 26, 0.012)
b = bmesh.new()
tube(b, [f[0] for f in fr], [f[1] for f in fr], [f[2] for f in fr], [0.07] * len(fr), [0.02] * len(fr), 4.0, 16, 0)
HEAD.append(mk('strap', b, ['patch'], [SUB]))

# ----------------------------------------------------------------------------- open eye (character left, +X)
E = V((0.34, -0.76, 0.18)); R_EYE = 0.14
b = bmesh.new(); ell(b, E, (R_EYE,) * 3, 0, 64, 32)
for f in b.faces:
    d = (f.calc_center_median() - E).normalized()
    f.material_index = 1 if d.dot(V((0, -1, 0))) > math.cos(math.radians(13)) else 0
HEAD.append(mk('eyeball', b, ['iris', 'pupil']))
b = bmesh.new(); ell(b, (E.x, E.y + 0.02, E.z), (0.20, 0.10, 0.20), 0, 32, 16); torus(b, (E.x, E.y - 0.06, E.z), 0.185, 0.04, 0)
HEAD.append(mk('socket', b, ['socket']))
b = bmesh.new(); ell(b, E, (0.175,) * 3, 0, 48, 24)
bmesh.ops.bisect_plane(b, geom=list(b.verts) + list(b.edges) + list(b.faces), plane_co=(0, 0, E.z + 0.056),
                       plane_no=(0, 0, 1), clear_outer=False, clear_inner=True)
bmesh.ops.holes_fill(b, edges=[e for e in b.edges if e.is_boundary], sides=0)
HEAD.append(mk('lid', b, ['mustard']))

# ----------------------------------------------------------------------------- teeth (strictly on the inner gum line)
def teeth(ys, jaw):
    b = bmesh.new(); tab = JAWT if jaw else MUZ
    for y in ys:
        rx = interp(y, tab)[0]
        for s in (1, -1):
            x = s * 0.64 * rx
            if jaw:   # base buried in jaw shell, tip points up
                bmesh.ops.create_cone(b, cap_ends=True, cap_tris=False, segments=10, radius1=0.03, radius2=0.003,
                                      depth=0.126, matrix=M.Translation((x, y, -0.2525)))
            else:     # base buried in muzzle, tip points down
                bmesh.ops.create_cone(b, cap_ends=True, cap_tris=False, segments=10, radius1=0.003, radius2=0.03,
                                      depth=0.125, matrix=M.Translation((x, y, -0.2625)))
    return b

HEAD.append(mk('teethU', teeth([-0.62, -0.78, -0.94, -1.10, -1.22], False), ['tooth']))

# ----------------------------------------------------------------------------- jaw
b = bmesh.new()
tube(b, [V((0, y, -0.35)) for y, rx, rz in JAWT], [X] * len(JAWT), [Z] * len(JAWT),
     [m[1] for m in JAWT], [m[2] for m in JAWT], 3.0, 28, 0)
JAW.append(mk('jawShell', b, ['plush'], [SUB], JROT))
JAW.append(mk('teethL', teeth([-0.70, -0.86, -1.02, -1.16, -1.27], True), ['tooth'], (), JROT))
b = bmesh.new()
for s in (1, -1):
    cyl(b, (s * 0.37, PIV.y, PIV.z), (s * 0.37, -0.56, -0.36), 0.035, 0)       # hinge arms
    cyl(b, (s * 0.37, PIV.y, PIV.z), (s * 0.37, PIV.y + 0.002, PIV.z), 0.055, 0)  # knuckles
JAW.append(mk('jawArms', b, ['steel'], (), JROT))

# ----------------------------------------------------------------------------- join into exactly 2 objects
def join(objs, name):
    ctx = dict(active_object=objs[0], selected_editable_objects=objs, selected_objects=objs)
    with bpy.context.temp_override(**ctx): bpy.ops.object.join()
    o = objs[0]; o.name = name; o.data.name = name
    o.modifiers.new('WeightedNormal', 'WEIGHTED_NORMAL').keep_sharp = True
    return o

head = join(HEAD, 'Head'); jaw = join(JAW, 'Jaw')

# ----------------------------------------------------------------------------- camera / lights / render
cam = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera')); COL.objects.link(cam)
cam.location = (1.6, -3.2, 0.45); cam.data.lens = 32
cam.rotation_euler = (V((0, -0.3, 0.1)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
sc.camera = cam
def light(name, loc, energy, color, size):
    l = bpy.data.lights.new(name, 'AREA'); l.energy = energy; l.color = color; l.size = size
    o = bpy.data.objects.new(name, l); COL.objects.link(o); o.location = loc
    o.rotation_euler = (V((0, -0.3, 0.3)) - V(loc)).to_track_quat('-Z', 'Y').to_euler()
light('Key', (3.0, -3.2, 3.0), 700, (1.0, 0.86, 0.70), 2.5)
light('Fill', (-3.5, -2.5, 0.8), 160, (0.60, 0.74, 1.0), 3.0)
light('Rim', (-1.5, 3.2, 2.6), 520, (0.85, 0.92, 1.0), 1.5)
w = bpy.data.worlds.new('W'); w.use_nodes = True; sc.world = w
w.node_tree.nodes['Background'].inputs['Color'].default_value = hexc('#0B0B0E')
w.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.35
sc.render.engine = 'CYCLES'; cy = sc.cycles
cy.samples = SAMPLES; cy.use_denoising = True; cy.denoiser = 'OPENIMAGEDENOISE'; cy.sample_clamp_indirect = 2.0
sc.render.resolution_x = sc.render.resolution_y = RES; sc.render.resolution_percentage = 100
sc.render.filepath = os.path.join(OUT, 'fox_head_v1.png'); sc.render.image_settings.file_format = 'PNG'

meshes = [o.name for o in bpy.data.objects if o.type == 'MESH']
print('MESH OBJECTS:', meshes, '| Head verts', len(head.data.vertices), '| Jaw verts', len(jaw.data.vertices))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, 'fox_head_v1.blend'))
bpy.ops.render.render(write_still=True)
print('DONE', sc.render.filepath)
