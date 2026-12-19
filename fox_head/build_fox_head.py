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
    nz.inputs['Scale'].default_value = 30.0; nz.inputs['Detail'].default_value = 15.0
    nz.inputs['Roughness'].default_value = 0.75; nz.inputs['Distortion'].default_value = 0.2
    L.new(_objcoord(nt), nz.inputs['Vector'])
    cr = N.new('ShaderNodeValToRGB'); e = cr.color_ramp.elements
    e[0].position, e[0].color = stops[0][0], hexc(stops[0][1])
    e[1].position, e[1].color = stops[1][0], hexc(stops[1][1])
    for pos, col in stops[2:]:
        el = e.new(pos); el.color = hexc(col)
    L.new(nz.outputs['Fac'], cr.inputs['Fac'])
    ao = N.new('ShaderNodeAmbientOcclusion'); ao.inputs['Distance'].default_value = 0.45
    mx = N.new('ShaderNodeMix'); mx.data_type = 'RGBA'; mx.blend_type = 'MULTIPLY'
    mx.inputs[0].default_value = 1.0
    L.new(cr.outputs['Color'], mx.inputs[6]); L.new(ao.outputs['AO'], mx.inputs[7])
    I['Metallic'].default_value = 0.0; I['Roughness'].default_value = 0.88
    I['Roughness'].default_value = 0.88
    I['Sheen Weight'].default_value = 0.25; I['Sheen Roughness'].default_value = 0.45
    # edge wear (Pointiness) lightens ridges, AO crevice grime (#452909) darkens recesses
    gp = N.new('ShaderNodeNewGeometry'); pr = N.new('ShaderNodeValToRGB')
    pr.color_ramp.elements[0].position = 0.52; pr.color_ramp.elements[1].position = 0.62
    L.new(gp.outputs['Pointiness'], pr.inputs['Fac'])
    wear = N.new('ShaderNodeMix'); wear.data_type = 'RGBA'; wear.blend_type = 'SCREEN'; wear.inputs[0].default_value = 0.0
    wc = N.new('ShaderNodeMath'); wc.operation = 'MULTIPLY'; wc.inputs[1].default_value = 0.05
    L.new(pr.outputs['Color'], wc.inputs[0]); L.new(wc.outputs[0], wear.inputs[0])
    wear.inputs[7].default_value = hexc('#E8C060')
    L.new(mx.outputs[2], wear.inputs[6])
    gr = N.new('ShaderNodeMix'); gr.data_type = 'RGBA'; gr.blend_type = 'MIX'
    inv = N.new('ShaderNodeMath'); inv.operation = 'SUBTRACT'; inv.inputs[0].default_value = 1.0
    L.new(ao.outputs['AO'], inv.inputs[1]); L.new(inv.outputs[0], gr.inputs[0])
    gr.inputs[7].default_value = hexc('#4D3005'); L.new(wear.outputs[2], gr.inputs[6])
    L.new(gr.outputs[2], I['Base Color'])
    # directional felt fibers: stretched noise (scale 500) + fine felt noise, strength 0.20
    nzf = N.new('ShaderNodeTexNoise'); nzf.inputs['Scale'].default_value = 600.0; nzf.inputs['Detail'].default_value = 3.0
    mp = N.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = (1.0, 0.18, 1.0)
    L.new(_objcoord(nt), mp.inputs['Vector']); L.new(mp.outputs[0], nzf.inputs['Vector'])
    bp = N.new('ShaderNodeBump'); bp.inputs['Strength'].default_value = 0.38; L.new(nzf.outputs['Fac'], bp.inputs['Height'])
    nzm = N.new('ShaderNodeTexNoise'); nzm.inputs['Scale'].default_value = 45.0; nzm.inputs['Detail'].default_value = 6.0
    L.new(_objcoord(nt), nzm.inputs['Vector'])
    bp2 = N.new('ShaderNodeBump'); bp2.inputs['Strength'].default_value = 0.25; L.new(nzm.outputs['Fac'], bp2.inputs['Height'])
    L.new(bp.outputs['Normal'], bs.inputs['Normal'])
    return m

MAT = dict(
    black=solid('Mouth_Black', '#050507', 0.78),
    plush=plush('Plush_Aged', [(0.30, '#26270C'), (0.50, '#66661A'), (0.68, '#8A8A26'), (0.85, '#A09C30')]),
    pale=plush('Plush_PaleGold', [(0.25, '#16170A'), (0.50, '#2C2D0E'), (0.75, '#44461A')]),
    mustard=plush('Plush_Lid', [(0.25, '#6E4A10'), (0.55, '#B8801A'), (0.80, '#D89614')]),
    nose=solid('Nose_Black', '#08080A', 0.16),
    steel=solid('Gunmetal', '#4A5058', 0.25, 0.95),
    patch=solid('Eyepatch_Purple', '#3E2266', 0.78, 0.0, (300.0, 0.22, 6.0)),
    socket=solid('Socket_Black', '#050507', 0.9),
    bezel=solid('Eye_Bezel', '#1A0F08', 0.8),
    rod=solid('Hinge_Rod', '#B4B8C2', 0.3, 0.90),
    iris=solid('Iris', '#DDD4A0', 0.3),
    pupil=solid('Pupil', '#000000', 0.2),
    tooth=solid('Teeth_Ivory', '#EAE4D2', 0.35),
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
JROT = M.Translation(PIV) @ M.Rotation(math.radians(29), 4, 'X') @ M.Translation(-PIV)
X, Y, Z = V((1, 0, 0)), V((0, 1, 0)), V((0, 0, 1))

# ----------------------------------------------------------------------------- base skin
_M0 = [(-0.40, .46, .17), (-0.70, .40, .15), (-1.00, .33, .13), (-1.20, .28, .115), (-1.31, .23, .10), (-1.37, .14, .07)]
MUZ = [(-0.40 + (y + 0.40) * 0.70, rx * (1 + 0.36 * (-0.40 - y) / 0.97), rz) for y, rx, rz in _M0]  # 25% shorter, wider pads
MUZ[-1] = (MUZ[-1][0], 0.17, 0.09)
_JY = [-0.32, -0.55, -0.80, -0.95, -1.05, -1.10]
_JZ = [.07, .07, .066, .062, .054, .04]
JAWT = [(y, 1.0 * interp(min(y, MUZ[0][0]), MUZ)[0], z) for y, z in zip(_JY, _JZ)]
JAWT[-1] = (JAWT[-1][0], JAWT[-1][1] * 0.6, JAWT[-1][2])

bm = bmesh.new()
ell(bm, (0, -0.25, 0.13), (0.60, 0.44, 0.47), 0, 40, 20)                     # domed cranium
ell(bm, (0, -0.45, 0.10), (0.58, 0.42, 0.22), 0, 32, 16)                 # face plane (eyes/brow)
ell(bm, (0, -0.04, -0.14), (0.64, 0.42, 0.26), 0, 32, 16)                 # cheek / lower skull
tube(bm, [V((0, y, -0.25 + rz)) for y, rx, rz in MUZ], [X] * len(MUZ), [Z] * len(MUZ),
     [m[1] for m in MUZ], [m[2] for m in MUZ], 3.0, 28, 1)               # compact pale muzzle, flat underside
EC = V((0.34, -0.74, 0.22))                                               # recessed eye cavity (boolean, black walls)
b = bmesh.new(); ell(b, EC, (0.2, 0.17, 0.2), 2, 24, 12)
ecut = mk('eyecut', b, ['plush', 'pale', 'black'])
skinA = mk('skinA', bm, ['plush', 'pale', 'black'],
           [('SMOOTH', dict(factor=0.6, iterations=10)), SUB, ('SMOOTH', dict(factor=0.5, iterations=6))])
bpy.data.objects.remove(ecut)
for pg in skinA.data.polygons:
    if False:
        pg.material_index = 2
for pg in skinA.data.polygons:                                            # pitch-black mouth roof
    if pg.normal.z < -0.85 and pg.center.z < -0.2 and pg.center.y < -0.40 and abs(pg.center.x) < 0.45:
        pg.material_index = 2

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
# ONE sculpted V-brow arch: wide, flat and sunk into the dome so it blends in; lowest at the nose bridge
fr = surf_path([(-0.66, -0.30, 0.64), (0, -1.0, 0.43), (0.66, -0.30, 0.64)], 41, -0.075)
n = len(fr)
tp = [0.3 + 0.7 * math.sin(math.pi * i / (n - 1)) ** 0.6 for i in range(n)]
tube(bm, [f[0] for f in fr], [f[1] for f in fr], [f[2] for f in fr],
     [0.05 * t for t in tp], [0.018 * t for t in tp], 2.0, 24)
def wedge(s, p0, L, ay, bz, ang=28, dz=0.0):
    """Thick rounded fur tuft: elliptical loft from the cheek outward, swept back, blunt rounded tip."""
    b = bmesh.new(); d = V((s * math.cos(math.radians(ang)), math.sin(math.radians(ang)), 0)); A = V((-d.y * s, d.x * s, 0)).normalized()
    N_ = 12; C = []; ra = []; rb = []
    for k in range(N_):
        t = k / (N_ - 1) * 0.95; f = (1 - t ** 2.5) ** 0.55 + 0.12
        C.append(V(p0) + d * (L * t) + Z * (-dz * t ** 2.2)); ra.append(ay * f); rb.append(bz * f)
    tube(b, C, [A] * N_, [Z] * N_, ra, rb, 2.6, 20)
    bmesh.ops.recalc_face_normals(b, faces=b.faces[:])
    return b
_tx = bpy.data.textures.new('FurGrain', 'CLOUDS'); _tx.noise_scale = 0.06; _tx.noise_depth = 3
skinB = mk('skinB', bm, ['plush'], [('SUBSURF', dict(levels=3, render_levels=3)), ('DISPLACE', dict(texture=_tx, strength=0.012, mid_level=0.5, direction='NORMAL'))]); HEAD += [skinA, skinB]
for s in (1, -1):
    HEAD.append(mk('tuft', wedge(s, (s * 0.30, -0.50, -0.08), 0.78, 0.26, 0.11, 10, 0.46), ['plush'], [BEV(0.02, 3), ('SUBSURF', dict(levels=2, render_levels=2))]))
bmq = bmesh.new(); bmq.from_mesh(skinA.data); bmq.from_mesh(skinB.data); bvh = BVHTree.FromBMesh(bmq); bmq.free()

# ----------------------------------------------------------------------------- ears + hinge rods
def leaf(bm, W, Ln, T, mat, yoff=0.0, zoff=0.0, rings=22, n=20):
    C = []; ra = []; rb = []
    for i in range(rings):
        t = i / (rings - 1) * 0.995
        w = W * (1 + 0.30 * math.sin(math.pi * t ** 0.7)) * (1 - t ** 3.5) ** 0.5 * (0.7 + 0.3 * min(1, t * 4))
        C.append(V((0, yoff, zoff + Ln * t))); ra.append(max(w, 0.004)); rb.append(max(T * w / W, 0.004))
    tube(bm, C, [X] * rings, [Y] * rings, ra, rb, 2.4, n, mat)

def single(name, fn, mats, mods=()):
    b = bmesh.new(); fn(b); return mk(name, b, mats, mods)

for s in (1, -1):
    outer = single('earO', lambda b: leaf(b, .20, .60, .07, 0), ['plush'], [SUB])
    inner = single('earI', lambda b: leaf(b, .155, .50, .03, 0, yoff=-0.050, zoff=.05), ['pale'], [SUB])
    piv = V((s * 0.36, -0.05, 0.53)); Mx = M.Translation(piv) @ M.Rotation(math.radians(45 * s), 4, 'Y')
    for o in (outer, inner): o.data.transform(Mx); HEAD.append(o)
    b = bmesh.new()
    cyl(b, (s * 0.32, -0.05, 0.46), (s * 0.36, -0.05, 0.60), 0.04, 0)       # single short ear stem
    HEAD.append(mk('rods%d' % s, b, ['rod']))
b = bmesh.new(); cyl(b, (-0.46, *PIV[1:]), (0.46, *PIV[1:]), 0.05, 0, 20)     # jaw hinge pin
HEAD.append(mk('pin', b, ['steel']))

# ----------------------------------------------------------------------------- nose (wide rounded-triangle prism, seated on the muzzle tip)
def rtri(cs, rho, k=8):
    P = []; n = len(cs); ang = []
    for i in range(n):
        d = (cs[(i + 1) % n][0] - cs[i][0], cs[(i + 1) % n][1] - cs[i][1]); ang.append(math.atan2(-d[0], d[1]))
    for i in range(n):
        a0 = ang[i - 1]; a1 = ang[i]
        while a1 < a0: a1 += 2 * math.pi
        for j in range(k):
            t = a0 + (a1 - a0) * j / (k - 1); P.append((cs[i][0] + rho * math.cos(t), cs[i][1] + rho * math.sin(t)))
    return P
poly = rtri([(0.085, -0.025), (-0.085, -0.025), (-0.055, -0.065), (0.055, -0.065)], 0.03)
b = bmesh.new()
F = [b.verts.new((x*0.95, -1.14, z*1.5-0.06)) for x, z in poly]; Bk = [b.verts.new((x*1.45, -0.93, z*1.2+0.035)) for x, z in poly]
b.faces.new(F); b.faces.new(Bk)
for i in range(len(F)):
    j = (i + 1) % len(F); b.faces.new((F[i], F[j], Bk[j], Bk[i]))
HEAD.append(mk('nose', b, ['nose'], [BEV(0.03, 4), SUB]))

# ----------------------------------------------------------------------------- eyepatch (character right, -X) on the FRONT of the face + strap
def patch_mesh(cx, cz, a, bb, th, n_r=7, n_s=40):
    b = bmesh.new()
    def pt(r, ang, off):
        u = a * r * math.cos(ang); v = bb * r * math.sin(ang)
        x = cx + u * math.cos(th) - v * math.sin(th); z = cz + u * math.sin(th) + v * math.cos(th)
        h, n = proj(V((x, -0.78, z)))
        return h + n * (0.018 * max(0.0, 1 - r ** 4) ** 0.5 + 0.012 + off)
    L = []
    for off in (0.0, -0.04):
        c = b.verts.new(pt(0, 0, off))
        rg = [[b.verts.new(pt(k / n_r, 2 * math.pi * i / n_s, off)) for i in range(n_s)] for k in range(1, n_r + 1)]
        for i in range(n_s): b.faces.new((c, rg[0][i], rg[0][(i + 1) % n_s]))
        for k in range(n_r - 1):
            for i in range(n_s):
                j = (i + 1) % n_s; b.faces.new((rg[k][i], rg[k + 1][i], rg[k + 1][j], rg[k][j]))
        L.append(rg[-1])
    for i in range(n_s):
        j = (i + 1) % n_s; b.faces.new((L[0][i], L[0][j], L[1][j], L[1][i]))
    return b
HEAD.append(mk('patch', patch_mesh(-0.20, 0.40, 0.58, 0.13, math.radians(-24)), ['patch'], [SUB]))
fr = surf_path([(-0.30, -0.80, 0.42), (0.03, -0.46, 0.50), (0.36, -0.10, 0.52)], 30, 0.008)
b = bmesh.new()
tube(b, [f[0] for f in fr], [f[1] for f in fr], [f[2] for f in fr], [0.11 - 0.06 * i / (len(fr) - 1) for i in range(len(fr))], [0.006] * len(fr), 4.0, 16, 0)



# starred bandana texture (procedural image, object-space x/z mapping)
import numpy as np
_n = 256; _img = np.zeros((_n, _n, 4), dtype=np.float32); _img[..., :] = (0.20, 0.09, 0.42, 1)
def _star(cx, cy, R, r):
    pts = [(cx + (R if k % 2 == 0 else r) * math.sin(math.pi * k / 5), cy + (R if k % 2 == 0 else r) * math.cos(math.pi * k / 5)) for k in range(10)]
    for k in range(10):
        (x0, y0), (x1, y1) = pts[k], pts[(k + 1) % 10]
        for t in np.linspace(0, 1, 60):
            x = int((x0 + (x1 - x0) * t) % _n); y = int((y0 + (y1 - y0) * t) % _n)
            for dx in (0, 1):
                for dy in (0, 1): _img[(y + dy) % _n, (x + dx) % _n] = (0.72, 0.62, 0.86, 1)
_star(64, 64, 40, 17); _star(192, 192, 40, 17); _star(192, 60, 18, 8); _star(60, 196, 18, 8)
_im = bpy.data.images.new('StarTex', _n, _n); _im.pixels.foreach_set(_img.ravel()); _im.pack()
_nt = MAT['patch'].node_tree; _bs = [n for n in _nt.nodes if n.type == 'BSDF_PRINCIPLED'][0]
_tc = _nt.nodes.new('ShaderNodeTexCoord'); _sp = _nt.nodes.new('ShaderNodeSeparateXYZ'); _cb = _nt.nodes.new('ShaderNodeCombineXYZ')
_mp = _nt.nodes.new('ShaderNodeMapping'); _mp.inputs['Scale'].default_value = (2.6, 2.6, 1.0)
_it = _nt.nodes.new('ShaderNodeTexImage'); _it.image = _im; _it.extension = 'REPEAT'
_nt.links.new(_tc.outputs['Object'], _sp.inputs[0]); _nt.links.new(_sp.outputs['X'], _cb.inputs['X']); _nt.links.new(_sp.outputs['Z'], _cb.inputs['Y'])
_nt.links.new(_cb.outputs[0], _mp.inputs['Vector']); _nt.links.new(_mp.outputs[0], _it.inputs['Vector']); _nt.links.new(_it.outputs['Color'], _bs.inputs['Base Color'])
# whisker dots on the muzzle
b = bmesh.new()
for sx in (1, -1):
    for (x, z) in ((0.11, 0.16), (0.19, 0.13), (0.15, 0.06), (0.24, 0.07)):
        h, n = proj(V((sx * x * 0.9, -1.0, z - 0.03))); ell(b, h + n * 0.002, (0.014, 0.014, 0.014), 0, 10, 6)
HEAD.append(mk('whiskers', b, ['nose']))

# smooth matte-black bezel ring around the eye opening (cylinder links + joints, Subsurf 3)
bb_ = bmesh.new(); NR = 64; NC = 16; RR = 0.128; TR = 0.010
ec = V((0.34, 0, 0.22)); hy = []
for i in range(NR):
    t = 2 * math.pi * i / NR
    hy.append(proj(V((0.34 + RR * math.cos(t), -0.78, 0.22 + RR * math.sin(t))))[0].y)
for _ in range(6): hy = [(hy[i - 1] + 2 * hy[i] + hy[(i + 1) % NR]) / 4 for i in range(NR)]
nz_ = proj(V((0.34, -0.78, 0.22)))[1].normalized()
vv = []
for i in range(NR):
    t = 2 * math.pi * i / NR
    rd = V((math.cos(t), 0, math.sin(t))); cpt = V((0.34 + RR * math.cos(t), hy[i] + 0.012, 0.22 + RR * math.sin(t)))
    row = []
    for j in range(NC):
        ph = 2 * math.pi * j / NC
        row.append(bb_.verts.new(cpt + (rd * math.cos(ph) + nz_ * math.sin(ph)) * TR))
    vv.append(row)
for i in range(NR):
    for j in range(NC):
        bb_.faces.new((vv[i][j], vv[i][(j + 1) % NC], vv[(i + 1) % NR][(j + 1) % NC], vv[(i + 1) % NR][j]))
bmesh.ops.recalc_face_normals(bb_, faces=bb_.faces[:])
_lc = proj(V((0.34, -0.78, 0.335)))[0]
bl = bmesh.new(); ell(bl, (0.34, _lc.y + 0.005, 0.335), (0.15, 0.035, 0.03), 0, 24, 12)
HEAD.append(mk('eyelid', bl, ['plush'], [SUB]))
HEAD.append(mk('eyeBezel', bb_, ['bezel'], [('SUBSURF', dict(levels=3, render_levels=3))]))
for o in HEAD[-1:]:
    for pg in o.data.polygons: pg.use_smooth = True

# ----------------------------------------------------------------------------- open eye (character left, +X): round pupil, eyelid, recessed in black cavity
_h, _n = proj(V((0.34, -0.78, 0.22))); E = V((0.34, _h.y + 0.06, 0.22)); R_EYE = 0.115
b = bmesh.new(); ell(b, E, (R_EYE,) * 3, 0, 64, 32)
em = solid('Eyeball', '#F0EBC8', 0.3); nt = em.node_tree; N = nt.nodes; L = nt.links; bs = N['Principled BSDF']
sub = N.new('ShaderNodeVectorMath'); sub.operation = 'SUBTRACT'; sub.inputs[1].default_value = tuple(E)
L.new(_objcoord(nt), sub.inputs[0])
sp = N.new('ShaderNodeSeparateXYZ'); L.new(sub.outputs[0], sp.inputs[0])
mxa = N.new('ShaderNodeMath'); mxa.operation = 'MULTIPLY'; L.new(sp.outputs[0], mxa.inputs[0]); L.new(sp.outputs[0], mxa.inputs[1])
mza = N.new('ShaderNodeMath'); mza.operation = 'MULTIPLY'; L.new(sp.outputs[2], mza.inputs[0]); L.new(sp.outputs[2], mza.inputs[1])
ad = N.new('ShaderNodeMath'); ad.operation = 'ADD'; L.new(mxa.outputs[0], ad.inputs[0]); L.new(mza.outputs[0], ad.inputs[1])
ad2 = N.new('ShaderNodeMath'); ad2.operation = 'SQRT'; L.new(ad.outputs[0], ad2.inputs[0])
cr = N.new('ShaderNodeValToRGB'); cr.color_ramp.interpolation = 'LINEAR'
_e = cr.color_ramp.elements
_e[0].position = 0.022; _e[0].color = (0, 0, 0, 1)
_e[1].position = 0.025; _e[1].color = hexc('#C9A83E')
_x = _e.new(0.052); _x.color = hexc('#8A6A20')
_x = _e.new(0.056); _x.color = hexc('#DCD6B8')
L.new(ad2.outputs[0], cr.inputs['Fac']); L.new(cr.outputs['Color'], bs.inputs['Base Color'])
bs.inputs['Coat Weight'].default_value = 1.0; bs.inputs['Coat Roughness'].default_value = 0.03
MAT['eyeball'] = em
for f in b.faces: f.smooth = True
HEAD.append(mk('eyeball', b, ['eyeball']))

# ----------------------------------------------------------------------------- teeth (upper and lower share the same X/Y on the rim wall)
TS = [-0.46 - 0.085 * i for i in range(6)]
def teeth(jaw):
    b = bmesh.new()
    pos = [(y, s, None) for y in TS for s in (1, -1)] + [(-1.03, 1, 0.06), (-1.03, -1, 0.06)]
    for y, s, xo in pos:
        rxj, rzj = interp(y, JAWT)[:2]; x = 0.85 * rxj if xo is None else xo; rb = min(0.046, 0.17 * rxj); D = 0.115 if xo is None else 0.13
        if True:
            if jaw:   # base buried in the rim wall, tip points up
                zs = -0.35 + rzj * (1 - 0.88 ** 3) ** (1 / 3); zc = zs - 0.03 + D / 2
                bmesh.ops.create_cone(b, cap_ends=True, cap_tris=False, segments=10, radius1=rb, radius2=0.016,
                                      depth=D, matrix=M.Translation((s * x, y, zc)))
            else:     # base buried in the muzzle, tip points down
                rxm, rzm = interp(y, MUZ)[:2]
                zs = (-0.25 + rzm) - rzm * (1 - min(0.99, x / rxm) ** 3) ** (1 / 3); zc = zs + 0.03 - D / 2
                bmesh.ops.create_cone(b, cap_ends=True, cap_tris=False, segments=10, radius1=0.008, radius2=rb,
                                      depth=D, matrix=M.Translation((s * x, y, zc)))
    return b
HEAD.append(mk('teethU', teeth(False), ['tooth']))

# ----------------------------------------------------------------------------- jaw (hollow U-shell, pitch-black interior)
n_j = len(JAWT)
b = bmesh.new()
tube(b, [V((0, y, -0.35)) for y, rx, rz in JAWT], [X] * n_j, [Z] * n_j, [m[1] for m in JAWT], [m[2] for m in JAWT], 3.0, 28, 0)
CJ = [(y + 0.05, rx * 0.86, rz) for y, rx, rz in JAWT[:-1]]
bc = bmesh.new()
tube(bc, [V((0, c[0], -0.29)) for c in CJ], [X] * len(CJ), [Z] * len(CJ), [c[1] for c in CJ], [c[2] for c in CJ], 3.0, 28, 1)
jcut = mk('jawcut', bc, ['plush', 'black'])
JAW.append(mk('jawShell', b, ['plush', 'black'],
              [('BOOLEAN', dict(object=jcut, operation='DIFFERENCE', solver='EXACT')), SUB], JROT))
bpy.data.objects.remove(jcut)
JAW.append(mk('teethL', teeth(True), ['tooth'], (), JROT))
b = bmesh.new()
for s in (1, -1):
    cyl(b, (s * 0.37, PIV.y, PIV.z), (s * 0.37, -0.56, -0.36), 0.035, 0)
    cyl(b, (s * 0.37, PIV.y, PIV.z), (s * 0.37, PIV.y + 0.002, PIV.z), 0.055, 0)
b.free()
b = bmesh.new()
for s_ in (1, -1):
    cyl(b, (s_ * 0.31, -0.30, -0.33), (s_ * 0.31, -0.55, -0.31), 0.050, 0, 20)   # hydraulic piston sleeve
    cyl(b, (s_ * 0.31, -0.53, -0.31), (s_ * 0.31, -0.78, -0.29), 0.026, 0, 14)  # piston rod
    cyl(b, (s_ * 0.31, -0.78, -0.29), (s_ * 0.31, -0.80, -0.29), 0.040, 0, 14)  # rod end cap
    cyl(b, (s_ * 0.42, -0.25, -0.38), (s_ * 0.42, -0.42, -0.38), 0.060, 0, 4)   # hinged corner bracket
    cyl(b, (s_ * 0.42, -0.27, -0.34), (s_ * 0.31, -0.30, -0.33), 0.030, 0, 10)
    cyl(b, (s_ * 0.40, -0.40, -0.40), (s_ * 0.30, -1.00, -0.40), 0.030, 0, 10)  # jaw bars along the floor
arch = [(0.42 * math.cos(math.pi * k / 16), -0.40 - 0.50 * (abs(math.cos(math.pi * k / 16))) ** 0 * 0 - 0.5 * (1 - abs(math.cos(math.pi * k / 16))) ** 2, -0.40) for k in range(17)]
for a_, b_ in zip(arch, arch[1:]): cyl(b, a_, b_, 0.030, 0, 10)
b.free()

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
cam.location = (1.6, -3.2, 0.45); cam.data.lens = 39
cam.rotation_euler = (V((0, -0.3, 0.1)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
sc.camera = cam
def light(name, loc, energy, color, size):
    l = bpy.data.lights.new(name, 'AREA'); l.energy = energy; l.color = color; l.size = size
    o = bpy.data.objects.new(name, l); COL.objects.link(o); o.location = loc
    o.rotation_euler = (V((0, -0.3, 0.3)) - V(loc)).to_track_quat('-Z', 'Y').to_euler()
light('Key', (2.2, -1.4, 4.2), 800, (1.0, 0.84, 0.66), 1.2)
light('Fill', (-3.5, -2.5, 0.8), 12, (0.60, 0.74, 1.0), 3.0)
light('Rim', (2.6, 2.2, 1.2), 150, (0.45, 0.65, 1.0), 1.0)
light('Rim2', (-2.6, 2.0, 1.6), 170, (0.45, 0.65, 1.0), 1.0)
w = bpy.data.worlds.new('W'); w.use_nodes = True; sc.world = w
wn = w.node_tree; WN = wn.nodes; WL = wn.links; bg = WN['Background']
tc = WN.new('ShaderNodeTexCoord'); gd = WN.new('ShaderNodeTexGradient'); gd.gradient_type = 'SPHERICAL'
mp2 = WN.new('ShaderNodeMapping'); mp2.inputs['Location'].default_value = (0, 0, 0)
WL.new(tc.outputs['Window'], mp2.inputs['Vector']); WL.new(mp2.outputs[0], gd.inputs['Vector'])
mp2.inputs['Location'].default_value = (-0.5, -0.5, -0.5); mp2.inputs['Scale'].default_value = (1.0, 1.0, 1.0)
rr = WN.new('ShaderNodeValToRGB'); rr.color_ramp.elements[0].position = 0.0; rr.color_ramp.elements[0].color = hexc('#08090B')
rr.color_ramp.elements[1].position = 0.9; rr.color_ramp.elements[1].color = hexc('#1C2027')
WL.new(gd.outputs['Fac'], rr.inputs['Fac']); WL.new(rr.outputs['Color'], bg.inputs['Color'])
bg.inputs['Strength'].default_value = 0.7
# camera-facing backdrop (#121418 soft radial gradient), shadow-catching studio cyc is not an extra Outliner mesh: world only
sc.render.film_transparent = False
sc.render.engine = 'CYCLES'; cy = sc.cycles
cy.samples = SAMPLES; cy.use_denoising = True; cy.denoiser = 'OPENIMAGEDENOISE'; cy.sample_clamp_indirect = 2.0
sc.render.resolution_x = sc.render.resolution_y = RES; sc.render.resolution_percentage = 100
sc.view_settings.view_transform = 'Standard'; sc.render.filepath = os.path.join(OUT, 'fox_head_final.png'); sc.render.image_settings.file_format = 'PNG'

meshes = [o.name for o in bpy.data.objects if o.type == 'MESH']
print('MESH OBJECTS:', meshes, '| Head verts', len(head.data.vertices), '| Jaw verts', len(jaw.data.vertices))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, 'fox_head_final.blend'))
if not os.environ.get('FOX_SKIPRENDER'): bpy.ops.render.render(write_still=True)
print('DONE', sc.render.filepath)

# ----------------------------------------------------------------------------- UV unwrap, 2K PBR bake, export
if os.environ.get('FOX_EXPORT'):
    import shutil, zipfile
    EX = os.environ['FOX_EXPORT']; os.makedirs(EX, exist_ok=True); BK = 2048
    sc.cycles.samples = 16; sc.cycles.use_denoising = False
    for o in (head, jaw):
        for m in list(o.modifiers): bpy.ops.object.select_all(action='DESELECT')
    baked = {}
    for o in (head, jaw):
        for x in bpy.data.objects: x.select_set(False)
        bpy.context.view_layer.objects.active = o; o.select_set(True)
        bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
        bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.003)
        bpy.ops.object.mode_set(mode='OBJECT')
        old = [sl.material for sl in o.material_slots]
        imgs = {}
        for kind in ('BaseColor', 'Roughness', 'Normal'):
            im = bpy.data.images.new(o.name + '_' + kind, BK, BK, alpha=False)
            im.colorspace_settings.name = 'sRGB' if kind == 'BaseColor' else 'Non-Color'; imgs[kind] = im
        def bake(kind, typ, **kw):
            for m in old:
                tn = m.node_tree.nodes.new('ShaderNodeTexImage'); tn.image = imgs[kind]
                m.node_tree.nodes.active = tn
            for k, v in kw.items(): setattr(bpy.context.scene.render.bake, k, v)
            bpy.ops.object.bake(type=typ, margin=8)
            for m in old:
                for tn in [n for n in m.node_tree.nodes if n.type == 'TEX_IMAGE']: m.node_tree.nodes.remove(tn)
        bk = sc.render.bake
        bk.use_pass_direct = False; bk.use_pass_indirect = False; bk.use_pass_color = True
        bake('BaseColor', 'DIFFUSE'); bake('Roughness', 'ROUGHNESS'); bake('Normal', 'NORMAL')
        for kind, im in imgs.items():
            im.filepath_raw = os.path.join(EX, o.name + '_' + kind + '.png'); im.file_format = 'PNG'; im.save()
        nm = bpy.data.materials.new(o.name + '_PBR'); nm.use_nodes = True; nt_ = nm.node_tree; bs_ = nt_.nodes['Principled BSDF']
        t1 = nt_.nodes.new('ShaderNodeTexImage'); t1.image = imgs['BaseColor']; nt_.links.new(t1.outputs[0], bs_.inputs['Base Color'])
        t2 = nt_.nodes.new('ShaderNodeTexImage'); t2.image = imgs['Roughness']; nt_.links.new(t2.outputs[0], bs_.inputs['Roughness'])
        t3 = nt_.nodes.new('ShaderNodeTexImage'); t3.image = imgs['Normal']
        nmn = nt_.nodes.new('ShaderNodeNormalMap'); nt_.links.new(t3.outputs[0], nmn.inputs['Color']); nt_.links.new(nmn.outputs[0], bs_.inputs['Normal'])
        o.data.materials.clear(); o.data.materials.append(nm)
        for pg in o.data.polygons: pg.material_index = 0
        for im in imgs.values(): im.pack()
    for o in (head, jaw): o.select_set(True)
    for x in (cam,): x.select_set(False)
    bpy.ops.object.select_all(action='DESELECT'); head.select_set(True); jaw.select_set(True)
    bpy.context.view_layer.objects.active = head
    bpy.ops.export_scene.fbx(filepath=os.path.join(EX, 'GoldenFox_Head.fbx'), use_selection=True, path_mode='COPY', embed_textures=True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(EX, 'GoldenFox_Head.glb'), use_selection=True, export_format='GLB')
    bpy.ops.wm.obj_export(filepath=os.path.join(EX, 'GoldenFox_Head.obj'), export_selected_objects=True, export_materials=True, path_mode='COPY')
    bpy.ops.file.pack_all()
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(EX, 'GoldenFox_Head.blend'), compress=True)
    shutil.copy(os.path.join(OUT, 'fox_head_final.png'), os.path.join(EX, 'fox_head_final.png'))
    zp = os.path.join(OUT, 'GoldenFox_Head.zip')
    with zipfile.ZipFile(zp, 'w', zipfile.ZIP_DEFLATED) as z:
        for root, _, fs in os.walk(EX):
            for f in fs: z.write(os.path.join(root, f), os.path.relpath(os.path.join(root, f), EX))
    print('ZIP', zp, sorted(os.listdir(EX)))
