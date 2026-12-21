"""Blender (bpy) generator for Springbonnie / Foxy / Fredbear withered-style animatronics.
usage: python3 build.py <springbonnie|foxy|fredbear> <outdir> [samples] [res_scale]"""
import bpy, bmesh, math, random, sys, os
from mathutils import Vector

random.seed(7)
V = Vector

# ---------------------------------------------------------------- materials
def mat(name, col, rough=0.8, metal=0.0, grime=0.0, bump=0.0, emit=None, scale=6.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear(); N = nt.nodes; L = nt.links
    out = N.new('ShaderNodeOutputMaterial'); bs = N.new('ShaderNodeBsdfPrincipled')
    tc = N.new('ShaderNodeTexCoord')
    def noise(sc, det=8, rough_=0.55, dist=0.0):
        n = N.new('ShaderNodeTexNoise'); n.inputs['Scale'].default_value = sc; n.inputs['Detail'].default_value = det
        n.inputs['Roughness'].default_value = rough_; n.inputs['Distortion'].default_value = dist
        L.new(tc.outputs['Object'], n.inputs['Vector']); return n
    def ramp(src, lo, hi):
        r = N.new('ShaderNodeValToRGB'); r.color_ramp.elements[0].position = lo; r.color_ramp.elements[1].position = hi
        L.new(src, r.inputs['Fac']); return r.outputs['Color']
    def mixc(fac, a_, b_):
        x = N.new('ShaderNodeMix'); x.data_type = 'RGBA'
        if isinstance(fac, float): x.inputs[0].default_value = fac
        else: L.new(fac, x.inputs[0])
        for i, v in ((6, a_), (7, b_)):
            if isinstance(v, tuple): x.inputs[i].default_value = v
            else: L.new(v, x.inputs[i])
        return x.outputs[2]
    def mulf(src, f):
        k = N.new('ShaderNodeMath'); k.operation = 'MULTIPLY'; k.inputs[1].default_value = f; L.new(src, k.inputs[0]); return k.outputs[0]
    c = tuple(col[:3]) + (1,)
    if metal == 0 and grime > 0:
        warm = (col[0] * 0.55, col[1] * 0.42, col[2] * 0.3, 1)      # dirty brownish
        dark = (col[0] * 0.12, col[1] * 0.09, col[2] * 0.07, 1)
        pale = (min(1, col[0] * 1.35), min(1, col[1] * 1.3), min(1, col[2] * 1.2), 1)
        n1 = noise(scale, 8)
        blot = ramp(n1.outputs['Fac'], 0.30, 0.62)
        x = mixc(mulf(blot, grime), c, warm)                        # blotchy colour variation
        n2 = noise(scale * 4, 8, 0.6, 0.6)
        stain = ramp(n2.outputs['Fac'], 0.55, 0.78)
        x = mixc(mulf(stain, grime * 0.9), x, dark)                 # dark stains
        vo = N.new('ShaderNodeTexVoronoi'); vo.inputs['Scale'].default_value = scale * 9; L.new(tc.outputs['Object'], vo.inputs['Vector'])
        n3 = noise(scale * 2.5, 6)
        worn = N.new('ShaderNodeMath'); worn.operation = 'MULTIPLY'
        L.new(ramp(vo.outputs['Distance'], 0.0, 0.25), worn.inputs[0]); L.new(ramp(n3.outputs['Fac'], 0.55, 0.7), worn.inputs[1])
        x = mixc(mulf(worn.outputs[0], 0.35), x, pale)              # worn pale patches
        ng = N.new('ShaderNodeNewGeometry'); sp = N.new('ShaderNodeSeparateXYZ'); L.new(ng.outputs['Normal'], sp.inputs[0])
        dust = ramp(sp.outputs['Z'], 0.45, 1.0)
        x = mixc(mulf(dust, 0.22), x, pale)                         # dust on top faces
        ao = N.new('ShaderNodeAmbientOcclusion'); ao.inputs['Distance'].default_value = 0.6; ao.samples = 12
        aor = ramp(ao.outputs['AO'], 0.7, 0.99)
        x = mixc(aor, (col[0]*0.2, col[1]*0.12, col[2]*0.06, 1), x)                         # crease darkening
        L.new(x, bs.inputs['Base Color'])
        bs.inputs['Sheen Weight'].default_value = 0.6; bs.inputs['Sheen Roughness'].default_value = 0.5
        bs.inputs['Sheen Tint'].default_value = (min(1, col[0] * 1.5), min(1, col[1] * 1.5), min(1, col[2] * 1.5), 1)
        bs.inputs['Subsurface Weight'].default_value = 0.12; bs.inputs['Subsurface Radius'].default_value = (0.3, 0.12, 0.05)
        bs.inputs['Specular IOR Level'].default_value = 0.25
    elif metal and grime > 0:
        n1 = noise(scale, 8); n2 = noise(scale * 3, 8, 0.6, 0.5)
        rust = ramp(n2.outputs['Fac'], 0.52, 0.75)
        x = mixc(mulf(rust, 0.8), c, (0.22, 0.09, 0.03, 1))          # rust
        x = mixc(mulf(ramp(n1.outputs['Fac'], 0.4, 0.7), grime), x, (col[0] * 0.15, col[1] * 0.15, col[2] * 0.15, 1))
        L.new(x, bs.inputs['Base Color'])
    else:
        bs.inputs['Base Color'].default_value = c
    bs.inputs['Roughness'].default_value = rough; bs.inputs['Metallic'].default_value = metal
    if bump:
        n2 = noise(260, 4, 0.6); vo2 = N.new('ShaderNodeTexVoronoi'); vo2.inputs['Scale'].default_value = 90
        L.new(tc.outputs['Object'], vo2.inputs['Vector'])
        bp = N.new('ShaderNodeBump'); bp.inputs['Strength'].default_value = min(1, bump * 2.2); bp.inputs['Distance'].default_value = 0.02
        add = N.new('ShaderNodeMath'); add.operation = 'ADD'
        L.new(n2.outputs['Fac'], add.inputs[0]); L.new(vo2.outputs['Distance'], add.inputs[1])
        L.new(add.outputs[0], bp.inputs['Height']); L.new(bp.outputs['Normal'], bs.inputs['Normal'])
    if emit:
        bs.inputs['Emission Color'].default_value = emit; bs.inputs['Emission Strength'].default_value = 0.5
    L.new(bs.outputs[0], out.inputs[0])
    return m

M = {}
def make_mats():
    gold = (0.36, 0.17, 0.025, 1)
    M['fur'] = mat('fur', gold, 1.0, grime=1.0, bump=0.07, scale=40)
    M['belly'] = mat('belly', (0.52, 0.29, 0.04, 1), 0.95, grime=0.9, bump=0.12, scale=2)
    M['brown'] = mat('brown', (0.22, 0.10, 0.03, 1), 0.95, grime=0.85, bump=0.3, scale=2.2)
    M['dkfur'] = mat('dkfur', (0.30, 0.14, 0.03, 1), 0.9, grime=0.9, bump=0.2, scale=5)
    M['grey'] = mat('grey', (0.55, 0.55, 0.58, 1), 0.35)
    M['red'] = mat('red', (0.8, 0.02, 0.03, 1), 0.3)
    M['purple'] = mat('purple', (0.1, 0.008, 0.3, 1), 0.35, grime=0.5, bump=0.1)
    M['black'] = mat('black', (0.012, 0.01, 0.01, 1), 0.5)
    M['inside'] = mat('inside', (0.001, 0.0005, 0.0003, 1), 1.0)
    M['teeth'] = mat('teeth', (0.88, 0.88, 0.95, 1), 0.4, grime=1.0, scale=12)
    M['metal'] = mat('metal', (0.3, 0.3, 0.32, 1), 0.5, metal=1.0, grime=0.7, scale=10)
    M['rubber'] = mat('rubber', (0.09, 0.085, 0.085, 1), 0.55, grime=0.6, scale=6)
    M['eye'] = mat('eye', (0.55, 0.5, 0.38, 1), 0.3)
    M['eyeg'] = mat('eyeg', (0.22, 0.3, 0.1, 1), 0.4, emit=(0.3, 0.5, 0.1, 1))
    M['eyey'] = mat('eyey', (0.03, 0.02, 0.01, 1), 0.25, emit=(0.35, 0.3, 0.1, 1))
    M['eyed'] = mat('eyed', (0.02, 0.015, 0.01, 1), 0.6)
    M['earin'] = mat('earin', (0.30, 0.16, 0.05, 1), 0.9, grime=0.15, bump=0.1)

# ---------------------------------------------------------------- geometry helpers
TEX = None
TH = 1.2
def finish(o, m, sub=2, disp=0.0):
    global TEX
    o.data.materials.append(m)
    for p in o.data.polygons: p.use_smooth = True
    if sub:
        s = o.modifiers.new('sub', 'SUBSURF'); s.levels = min(sub, 2); s.render_levels = sub
    if disp:
        if TEX is None:
            TEX = bpy.data.textures.new('wrinkle', 'CLOUDS'); TEX.noise_scale = 0.22; TEX.noise_depth = 3
        d = o.modifiers.new('wr', 'DISPLACE'); d.texture = TEX; d.strength = disp; d.mid_level = 0.5
        d.texture_coords = 'GLOBAL'
    return o

def sphere(name, loc, sc, m, rot=(0, 0, 0), seg=40, rings=24, sub=0, disp=0.0):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=rings, radius=1, location=loc, rotation=rot)
    o = bpy.context.object; o.name = name; o.scale = sc
    return finish(o, m, sub, disp)

def rbox(name, loc, h, bev, m, rot=(0, 0, 0), sub=1, disp=0.0, bseg=5):
    bpy.ops.mesh.primitive_cube_add(size=2, location=loc, rotation=rot)
    o = bpy.context.object; o.name = name; o.scale = h
    bpy.ops.object.transform_apply(scale=True)
    b = o.modifiers.new('bv', 'BEVEL'); b.width = bev; b.segments = bseg; b.limit_method = 'NONE'
    return finish(o, m, sub, disp)

def interp(ctrl, n, e):
    pts = []
    for i in range(n):
        t = 0.02 + 0.96 * i / (n - 1)
        for k in range(len(ctrl) - 1):
            if ctrl[k][0] <= t <= ctrl[k + 1][0]:
                u = (t - ctrl[k][0]) / max(1e-6, ctrl[k + 1][0] - ctrl[k][0]); u = (1 - math.cos(u * math.pi)) / 2
                r = ctrl[k][1] * (1 - u) + ctrl[k + 1][1] * u; break
        else:
            r = ctrl[-1][1]
        if e:
            f = 1.0
            if t < e: f = math.sqrt(max(0, 1 - (1 - t / e) ** 2))
            if t > 1 - e: f = math.sqrt(max(0, 1 - (1 - (1 - t) / e) ** 2))
            r *= max(f, 0.04)
        pts.append((t, r))
    return pts

def lathe(name, a, b, ctrl, m, ysc=1.0, xsc=1.0, seg=36, up=(0, 0, 1), sub=1, e=0.14, n=18, disp=0.0, dome=0.0):
    a = V(a); b = V(b); ax = b - a; L = ax.length; axn = ax.normalized(); upv = V(up)
    if abs(axn.dot(upv)) > 0.97: upv = V((0, -1, 0)) if abs(axn.y) < 0.9 else V((1, 0, 0))
    ex = axn.cross(upv).normalized(); ey = axn.cross(ex).normalized()
    prof = interp(ctrl, n, e)
    bm = bmesh.new(); rings = []
    for t, r in prof:
        c = a + axn * (L * t)
        rings.append([bm.verts.new(c + ex * (r * xsc * math.cos(2 * math.pi * i / seg)) + ey * (r * ysc * math.sin(2 * math.pi * i / seg))) for i in range(seg)])
    for k in range(len(rings) - 1):
        for i in range(seg):
            bm.faces.new((rings[k][i], rings[k][(i + 1) % seg], rings[k + 1][(i + 1) % seg], rings[k + 1][i]))
    for ring, sgn, (t, r) in ((rings[0], -1, prof[0]), (rings[-1], 1, prof[-1])):
        c = a + axn * (L * t) + axn * sgn * (0.2 * L * 0.1 + dome)
        pv = bm.verts.new(c)
        for i in range(seg):
            bm.faces.new((ring[i], ring[(i + 1) % seg], pv) if sgn < 0 else (ring[(i + 1) % seg], ring[i], pv))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me); bpy.context.collection.objects.link(o)
    return finish(o, m, sub, disp)

def limb(name, a, b, r0, r1, m, bulge=0.12, ysc=1.0, **kw):
    r0 *= TH; r1 *= TH
    ctrl = [(0, r0), (0.5, (r0 + r1) / 2 * (1 + bulge)), (1, r1)]
    return lathe(name, a, b, ctrl, m, ysc=ysc, e=0.2, **kw)

def teeth(name, cx, cy, cz, rx, ry, n, a0, a1, size, up, m, w=0.022):
    for i in range(n):
        a = a0 + (a1 - a0) * i / (n - 1)
        p = V((cx + rx * math.cos(a), cy - ry * math.sin(a), cz))
        s = size * random.uniform(0.7, 1.15)
        if False: s *= 0.5
        d = V((0, 0, 1 if up else -1))
        tilt = V((math.cos(a) * 0.15, -math.sin(a) * 0.15, 0))
        lathe(f'{name}{i}', p, p + (d + tilt) * s, [(0, w*random.uniform(0.9,1.1)), (1, w*0.8)], m, seg=8, sub=1, e=0.2, n=6, up=(0, 1, 0), disp=0)

def blockteeth(name, cx, cy, cz, rx, ry, n, a0, a1, h, w, m, up):
    for i in range(n):
        a = a0 + (a1 - a0) * i / (n - 1)
        x = cx + rx * math.cos(a); y = cy - ry * math.sin(a)
        hh = h * random.uniform(0.85, 1.1)
        zc = cz + (-hh/2 if up else hh/2)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(x, y, zc))
        o = bpy.context.object; o.name = f'{name}{i}'
        o.scale = (w, w * 0.55, hh)
        o.rotation_euler = (0, 0, math.atan2(-ry * math.cos(a), -rx * math.sin(a)))
        bpy.ops.object.modifier_add(type='BEVEL'); o.modifiers[-1].width = w * 0.18; o.modifiers[-1].segments = 3
        finish(o, m, 1, 0)

def eye(side, cx, cy, cz, r, ring_m, iris_m, lidcol=None, tilt=0.0, nobrow=False):
    x = side * cx
    if not nobrow:
        sphere('socket', (x, cy + 0.03, cz), (r * 1.3, r * 0.8, r * 1.2), M['inside'], sub=0)
    sphere('eyeball', (x, cy - 0.04, cz), (r * 0.62, r * 0.45, r * 0.62), iris_m)
    sphere('iris', (x, cy - 0.085, cz - r * 0.04), (r * 0.42, r * 0.2, r * 0.42), ring_m)
    sphere('pupil', (x, cy - 0.085, cz - r * 0.04), (r * 0.12, r * 0.08, r * 0.16), M['black'])
    if nobrow:
        sphere('eyeball', (x, cy - 0.06, cz), (r * 0.78, r * 0.5, r * 0.78), M['eyed'], sub=1)
        sphere('catch', (x - side * r * 0.3, cy - 0.105, cz + r * 0.35), (r * 0.2, r * 0.08, r * 0.2), M['teeth'], sub=0)
        return
    sphere('browr', (x, cy - 0.015, cz + r * 1.15), (r * 1.9, r * 0.85, r * 0.65), lidcol or M['fur'], rot=(0.0, 0, 0), sub=0)
    # heavy brow lid
    lathe('brow', (x - side * r * 1.35, cy - 0.01, cz + r * 0.7), (x + side * r * 1.35, cy - 0.01, cz + r * 1.5), [(0, r * .6), (0.5, r * .75), (1, r * .5)], lidcol or M['fur'], ysc=0.8, up=(0, -1, 0), sub=1, e=0.2)

def bow(cx, cy, cz, s=1.0):
    for sd in (-1, 1):
        lathe('bow', (cx, cy, cz), (cx + sd * 0.2 * s, cy, cz + sd * 0.01), [(0, 0.03 * s), (1, 0.095 * s)], M['purple'], ysc=0.55, up=(0, -1, 0), e=0.06, n=10, disp=0.003)
    sphere('knot', (cx, cy - 0.01, cz), (0.05 * s, 0.045 * s, 0.05 * s), M['purple'])

def hand(wrist, d, spread=1.0, s=1.0):
    d = V(d).normalized(); w = V(wrist)
    sphere('palm', w + d * 0.06 * s, (0.075 * s, 0.065 * s, 0.075 * s), M['fur'], sub=0, disp=0.004)
    side = d.cross(V((0, -1, 0))).normalized()
    for i, off in enumerate((-1.5, -0.5, 0.5, 1.5)):
        fd = (d + side * off * 0.16 * spread + V((0, -0.05, 0))).normalized()
        st = w + d * 0.1 * s + side * off * 0.032 * s
        lathe('finger', st, st + fd * 0.11 * s, [(0, 0.04 * s), (1, 0.033 * s)], M['fur'], seg=14, sub=1, e=0.25, n=8, up=(0, -1, 0))
    td = (d + side * -2.2 * 0.16 + V((0, -0.2, 0))).normalized()
    st = w + d * 0.04 * s + side * -0.07 * s
    lathe('thumb', st, st + td * 0.09 * s, [(0, 0.04 * s), (1, 0.033 * s)], M['fur'], seg=14, sub=1, e=0.25, n=8, up=(0, -1, 0))

def fredhand(wrist, d):
    d = V(d).normalized(); w = V(wrist)
    sphere('palm', w + d * 0.12, (0.15, 0.1, 0.15), M['brown'], sub=1)
    side = d.cross(V((0, -1, 0))).normalized()
    for off in (-1.5, -0.5, 0.5, 1.5):
        fd = (d + side * off * 0.16 + V((0, -0.3, 0))).normalized()
        p = w + d * 0.2 + side * off * 0.105
        for seg_i, ln in enumerate((0.08, 0.065, 0.055)):
            q = p + fd * ln
            lathe('fseg', p, q, [(0, 0.066 - seg_i*0.006), (1, 0.064 - seg_i*0.006)], M['brown'], seg=12, sub=1, e=0.3, n=6, up=(0, -1, 0))
            sphere('fj', q, (0.058 - seg_i*0.005,)*3, M['dkfur'], sub=0)
            p = q
    td = (d - side * 0.9 + V((0, -0.3, 0))).normalized()
    p = w + d * 0.1 - side * 0.12
    for ln in (0.12, 0.1):
        q = p + td * ln
        lathe('tseg', p, q, [(0, 0.036), (1, 0.032)], M['brown'], seg=12, sub=1, e=0.3, n=6, up=(0, -1, 0)); p = q

def joint(p, r, s=1.0):
    p = V(p)
    # dark exposed core with gunmetal collars, rods and cables
    lathe('jcore', p - V((0, 0, r * 1.0)), p + V((0, 0, r * 1.0)), [(0, r * 0.62), (1, r * 0.62)], M['black'], seg=20, sub=0, e=0.1, n=6, up=(0, 1, 0))
    for sz in (-1, 1):
        lathe('jcollar', p + V((0, 0, sz * r * 0.9)), p + V((0, 0, sz * r * 0.6)), [(0, r * 0.85), (1, r * 0.85)], M['rubber'], seg=24, sub=0, e=0.12, n=5, up=(0, 1, 0))
    for sx in (-0.45, 0.45):
        lathe('jrod', p + V((sx * r, -r * 0.5, -r * 0.85)), p + V((sx * r, -r * 0.5, r * 0.85)), [(0, 0.012), (1, 0.012)], M['metal'], seg=8, sub=0, e=0.2, n=4, up=(0, 1, 0))
    lathe('jpin', p - V((r * 1.1, 0, 0)), p + V((r * 1.1, 0, 0)), [(0, r * 0.22), (1, r * 0.22)], M['metal'], seg=12, sub=0, e=0.1, n=4, up=(0, 0, 1))

# ---------------------------------------------------------------- body
def s_x(s): return 0.06 if s == 'L' else -0.06

def body(kind):
    W = {'springbonnie': 0.88, 'foxy': 0.84, 'fredbear': 1.15}[kind]
    DZ = 0.60 if kind == 'fredbear' else 0.0
    lower = M['brown'] if kind == 'foxy' else M['fur']
    legc = M['brown'] if kind == 'foxy' else M['fur']
    # torso
    ct = [(0, 0.3), (0.2, 0.4), (0.5, 0.5), (0.8, 0.52), (1, 0.32)] if DZ else [(0, 0.15), (0.2, 0.26), (0.5, 0.44), (0.8, 0.52), (1, 0.32)]
    lathe('torso', (0, 0, 1.25+DZ+(0.12 if DZ else 0)), (0, 0, 2.0+DZ), ct, M['fur'], xsc=W*(1.08 if DZ else 1), ysc=0.80, seg=48, n=24, sub=2, disp=0.012, e=0.1)
    if not DZ: lathe('waist', (0, 0, 1.2+DZ), (0, 0, 1.28+DZ), [(0, 0.1), (1, 0.1)], M['rubber'], xsc=W, ysc=0.8, seg=40, e=0.1, n=6)
    lathe('pelvis', (0, 0, 0.98+DZ), (0, 0, 1.26+DZ), [(0, 0.26), (0.5, 0.38), (1, 0.33)] if DZ else [(0, 0.2), (0.5, 0.26), (1, 0.26)], lower, xsc=W*1.0, ysc=0.82, seg=40, sub=2, disp=0.01, e=0.12)
    if False:
        lathe('pants', (0, 0, 0.84), (0, 0, 1.12), [(0, 0.27), (0.6, 0.32), (1, 0.32)], M['brown'], xsc=W, ysc=0.82, seg=48, sub=2, disp=0.01, e=0.06)
    if False: pass
    if not DZ: sphere('belly', (0, -0.37, 1.6+DZ), (0.36 * W, 0.1, 0.5) if DZ else (0.27 * W, 0.1, 0.3), M['belly'], sub=1)
    for i, z in enumerate((1.68+DZ, 1.46+DZ) if kind == 'fredbear' else (1.93, 1.83)):
        sphere('btn', (0, -0.46, z), (0.075, 0.03, 0.075) if kind == 'fredbear' else (0.026, 0.014, 0.026), M['black'] if i == 0 or kind != 'fredbear' else M['grey'], sub=0)
        if kind == 'fredbear':
            for hx in (-1, 1):
                for hz in (-1, 1):
                    sphere('bh', (hx*0.028, -0.485, z+hz*0.028), (0.012, 0.01, 0.012), M['inside'], sub=0)
    if kind == 'fredbear':
        # waist gap: wires, springs, central rod
        lathe('wcore', (0, 0, 1.24+DZ), (0, 0, 1.4+DZ), [(0, 0.2), (1, 0.2)], M['inside'], xsc=W*0.9, ysc=0.7, seg=32, sub=0, e=0.1, n=6)
        for k, wx in enumerate((-0.3, -0.12, 0.12, 0.3)):
            lathe('wwire', (wx*W, -0.15, 1.22+DZ), (wx*W*1.1, -0.17, 1.44+DZ), [(0, 0.018), (1, 0.018)], M['rubber'] if k % 2 else M['metal'], seg=8, sub=0, e=0.2, n=4, up=(0, 1, 0))
        lathe('wrod', (0, -0.1, 1.2+DZ), (0, -0.1, 1.46+DZ), [(0, 0.05), (1, 0.05)], M['metal'], seg=12, sub=0, e=0.2, n=4, up=(0, 1, 0))
    def patch(name, loc, sc):
        sphere(name + 'h', loc, sc, M['inside'], sub=0)
        for k in range(3):
            lathe(name + 'rib', V(loc) + V((-sc[0] * 0.8, -sc[1] * 0.2, (k - 1) * sc[2] * 0.5)), V(loc) + V((sc[0] * 0.8, -sc[1] * 0.2, (k - 1) * sc[2] * 0.5)), [(0, 0.012), (1, 0.012)], M['metal'], seg=8, sub=0, e=0.2, n=4)
    if kind == 'foxy':
        pass
    if kind == 'fredbear':
        lathe('collar', (0, 0, 1.97+DZ), (0, 0, 2.1+DZ), [(0, 0.3), (1, 0.28)], M['black'], xsc=W, ysc=0.8, seg=40, sub=1, e=0.3, n=8)
    # neck exposed endo
    limb('neck', (0, 0, 1.95+DZ), (0, 0, 2.3+DZ), 0.14, 0.14, M['metal'], bulge=0, seg=20)
    for z in (2.02+DZ, 2.1+DZ, 2.18+DZ):
        lathe('neckring', (0, 0, z), (0, 0, z + 0.025), [(0, 0.09), (1, 0.09)], M['rubber'], seg=20, e=0.3, n=6)
    # shoulders / arms
    arms = {
        'springbonnie': {'L': ((0.40, 0, 1.88), (0.54, -0.02, 1.3), (0.54, -0.10, 1.05)),
                         'R': ((-0.38, 0, 1.88), (-0.72, -0.05, 1.62), (-0.98, -0.35, 1.95))},
        'foxy': {'L': ((0.38, 0, 1.86), (0.56, -0.04, 1.3), (0.62, -0.18, 1.08)),
                 'R': ((-0.38, 0, 1.86), (-0.56, -0.04, 1.3), (-0.50, -0.18, 1.08))},
        'fredbear': {'L': ((0.58, 0, 1.82+DZ), (0.86, 0.0, 1.4+DZ), (0.8, -0.38, 0.78+DZ*0.5)),
                     'R': ((-0.58, 0, 1.82+DZ), (-0.86, 0.0, 1.4+DZ), (-0.8, -0.38, 0.78+DZ*0.5))},
    }[kind]
    for s, (sh, el, wr) in arms.items():
        sphere('shoulder', V(sh)+V((s_x(s),0,0.03)) if DZ else sh, (0.33, 0.3, 0.31) if DZ else (0.16,0.16,0.16), M['fur'], sub=1, disp=0.008)
        if False: lathe('sband', V(sh)+V((s_x(s),0,0.1)), V(sh)+V((s_x(s),0,0.17)), [(0,0.265),(1,0.24)], M['brown'], seg=32, sub=0, e=0.1, n=5)
        joint(V(sh) + V((0.0, 0, -0.02)), 0.0001)
        du = (V(el) - V(sh)).normalized(); dl = (V(wr) - V(el)).normalized()
        limb('uarm', sh, V(el) - du * 0.08, 0.15, 0.125, M['fur'], seg=32, disp=0.01)
        joint(el, 0.075 if not DZ else 0.13)
        if False: lathe('ering', V(el) + du*0.05*k - du*0.0, V(el) + du*0.07*k, [(0,0.12),(1,0.12)], M['rubber'], seg=20, sub=0, e=0.3, n=4)
        limb('larm', V(el) + dl * 0.08, wr, 0.16, 0.125, M['fur'], seg=32, disp=0.01)
        sphere('cuff', wr, (0.11, 0.11, 0.11), M['rubber'], sub=0)
        d = V(wr) - V(el)
        (fredhand(wr, d) if DZ else hand(wr, d, spread=1.0, s=1.9))
    # legs
    for sx in (-1, 1):
        hip = (sx * 0.22 * W, 0, 1.18+DZ); kn = (sx * 0.21 * W, -0.03, 0.72+DZ*0.5); an = (sx * 0.21 * W, 0.0, 0.17)
        limb('thigh', hip, V(kn) + V((0, 0, 0.08)), 0.4 if kind=='fredbear' else 0.24, 0.26 if kind=='fredbear' else 0.19, legc, seg=32, disp=0.01)
        joint(kn, 0.09 if not DZ else 0.115)
        if DZ:
            lathe('kcup', V(kn)+V((0,0,0.1)), V(kn)+V((0,0,0.13)), [(0,0.2),(1,0.2)], M['black'], seg=32, sub=0, e=0.1, n=4)
            lathe('tband', V(kn)+V((0,0,0.14)), V(kn)+V((0,0,0.3)), [(0,0.305),(1,0.325)], M['dkfur'], seg=32, sub=0, e=0.1, n=5)
        lathe('sband', (sx*0.21*W,-0.01,0.33), (sx*0.21*W,-0.01,0.43), [(0,0.2),(1,0.21)], M['dkfur'], seg=32, sub=0, e=0.1, n=5)
        limb('shin', V(kn) - V((0, 0, 0.08)), an, 0.25, 0.19, legc, seg=32, disp=0.01)
        lathe('foot', (sx * 0.21 * W, 0.16, 0.09), (sx * 0.21 * W, -0.36, 0.085), [(0, 0.25), (0.4, 0.31), (0.8, 0.27), (1, 0.18)], M['fur'], ysc=0.95, up=(0, 0, 1), seg=36, sub=2, disp=0.008, e=0.1)
        for tx in ((-0.105, -0.035, 0.035, 0.105) if DZ else (-0.07, 0, 0.07)):
            sphere('toe', (sx * 0.21 * W + tx, -0.38, 0.085), (0.05, 0.07, 0.05), M['fur'], sub=0)
            if not DZ: sphere('claw', (sx * 0.21 * W + tx, -0.44, 0.075), (0.02, 0.025, 0.02), M['black'], sub=0)

# ---------------------------------------------------------------- heads
def head_bunny():
    z = 1.97
    sphere('head', (0, 0.0, z), (0.27, 0.28, 0.31), M['fur'], seg=48, rings=32, sub=1, disp=0.01)
    lathe('muzzle', (0, -0.06, z - 0.05), (0, -0.80, z - 0.15), [(0, 0.20), (0.5, 0.15), (1, 0.10)], M['belly'], ysc=0.72, seg=40, sub=2, disp=0.006)
    sphere('nose', (0, -0.82, z - 0.07), (0.055, 0.035, 0.04), M['black'])
    sphere('cavity', (0, -0.26, z - 0.24), (0.12, 0.25, 0.08), M['inside'], sub=0)
    lathe('jaw', (0, -0.02, z - 0.31), (0, -0.50, z - 0.42), [(0, 0.17), (0.6, 0.13), (1, 0.09)], M['belly'], ysc=0.45, seg=36, sub=2, disp=0.006)
    teeth('tu', 0, -0.22, z - 0.17, 0.11, 0.25, 9, 0.2, math.pi - 0.2, 0.11, False, M['teeth'])
    teeth('tl', 0, -0.2, z - 0.345, 0.09, 0.22, 8, 0.25, math.pi - 0.25, 0.08, True, M['teeth'])
    for sd in (-1, 1):
        eye(sd, 0.13, -0.235, z + 0.06, 0.065, M['eye'], M['eyeg'], tilt=-0.3)
        sphere('cheek', (sd * 0.17, -0.2, z - 0.1), (0.08, 0.07, 0.07), M['belly'], sub=0)
        # long ears
        base = V((sd * 0.13, 0.02, z + 0.22)); tip = base + V((sd * (0.07 if sd > 0 else 0.0), 0.0, 0.62))
        lathe('ear1', base, tip, [(0, 0.13), (0.25, 0.17), (0.7, 0.16), (1, 0.10)], M['fur'], ysc=0.4, up=(0, -1, 0), sub=2, e=0.3, n=22)
        lathe('earin', base + V((0, -0.04, 0.05)), tip + V((0, -0.04, -0.12)), [(0, 0.07), (0.5, 0.095), (1, 0.05)], M['earin'], ysc=0.1, up=(0, -1, 0), sub=1, e=0.3, n=16)
    return z

def head_fox():
    z = 1.97
    sphere('head', (0, 0.0, z), (0.31, 0.32, 0.27), M['fur'], seg=48, rings=32, sub=1, disp=0.01)
    lathe('snout', (0, -0.06, z - 0.03), (0, -0.98, z - 0.15), [(0, 0.17), (0.5, 0.11), (1, 0.06)], M['fur'], ysc=0.66, seg=40, sub=2, disp=0.006)
    sphere('nose', (0, -1.0, z - 0.12), (0.05, 0.04, 0.04), M['black'])
    sphere('cavity', (0, -0.26, z - 0.27), (0.11, 0.22, 0.12), M['inside'], sub=0)
    lathe('jaw', (0, -0.02, z - 0.30), (0, -0.70, z - 0.40), [(0, 0.16), (0.6, 0.12), (1, 0.07)], M['fur'], ysc=0.45, seg=36, sub=2, disp=0.006)
    sphere('tongue', (0, -0.28, z - 0.37), (0.06, 0.15, 0.025), mat('tongue', (0.25, 0.03, 0.04, 1), 0.5), sub=0)
    teeth('tu', 0, -0.20, z - 0.15, 0.085, 0.27, 9, 0.25, math.pi - 0.25, 0.11, False, M['teeth'])
    teeth('tl', 0, -0.15, z - 0.38, 0.075, 0.22, 8, 0.25, math.pi - 0.25, 0.09, True, M['teeth'])
    for sd in (-1, 1):
        eye(sd, 0.12, -0.27, z + 0.06, 0.065, M['eye'], M['eyey'], tilt=-0.3)
        ex = sd * 0.13
        lathe('ear', V((sd * 0.12, 0.04, z + 0.18)), V((sd * 0.27, 0.04, z + 0.62)), [(0, 0.21), (0.35, 0.18), (1, 0.03)], M['fur'], ysc=0.45, up=(0, -1, 0), sub=2, e=0.04, disp=0.008)
        lathe('earin', V((sd * 0.13, 0.0, z + 0.24)), V((sd * 0.26, 0.0, z + 0.57)), [(0, 0.09), (0.4, 0.075), (1, 0.006)], M['earin'], ysc=0.15, up=(0, -1, 0), sub=1, e=0.04)
    # purple eye patch (character's right eye = -x)
    sphere('patch', (-0.12, -0.25, z + 0.065), (0.19, 0.07, 0.15), M['purple'], sub=0, disp=0.004)
    sphere('eye_r', (-0.12, -0.315, z + 0.06), (0.05, 0.03, 0.05), M['eyey'], sub=0)
    sphere('pupil_r', (-0.12, -0.34, z + 0.06), (0.025, 0.014, 0.03), M['black'], sub=0)
    return z

def head_fred():
    z = 2.0
    # upper head: tapered skull, wide cheek flare
    rbox('head', (0, 0.04, z + 0.14), (0.56, 0.44, 0.4), 0.34, M['fur'], sub=1, disp=0.008, bseg=8)
    rbox('upcheek', (0, -0.04, z - 0.16), (0.66, 0.42, 0.15), 0.12, M['fur'], sub=1, disp=0.008)
    rbox('hband', (0, 0.04, z + 0.46), (0.575, 0.455, 0.05), 0.05, M['brown'], sub=1)
    rbox('brshelf', (0, -0.3, z + 0.3), (0.4, 0.1, 0.05), 0.04, M['dkfur'], sub=1)
    # two muzzle lobes, black nose
    for sd in (-1, 1):
        rbox('lobe', (sd * 0.25, -0.32, z - 0.05), (0.31, 0.2, 0.15), 0.12, M['fur'], sub=1, disp=0.005)
        rbox('lobeband', (sd * 0.25, -0.325, z - 0.13), (0.315, 0.205, 0.045), 0.03, M['brown'], sub=1)
    sphere('nose', (0.0, -0.47, z + 0.06), (0.1, 0.05, 0.055), M['black'])
    # eyes: white, red iris
    for sd in (-1, 1):
        sphere('socket', (sd*0.26, -0.33, z + 0.17), (0.13, 0.07, 0.115), M['black'], sub=1)
        sphere('eyeball', (sd*0.26, -0.375, z + 0.17), (0.105, 0.05, 0.1), M['teeth'], sub=1)
        sphere('iris', (sd*0.26, -0.418, z + 0.17), (0.07, 0.012, 0.07), M['red'], sub=0)
        sphere('pupil', (sd*0.26, -0.428, z + 0.17), (0.02, 0.008, 0.02), M['teeth'], sub=0)
        sphere('brow', (sd*0.26, -0.36, z + 0.3), (0.15, 0.07, 0.04), M['dkfur'], sub=1, rot=(0.3, 0, sd*-0.2))
        sphere('ear', (sd * 0.62, 0.05, z + 0.62), (0.3, 0.12, 0.3), M['fur'], sub=1, disp=0.008, rot=(0, sd*0.4, 0)); rbox('hinge', (sd*0.52, 0.0, z + 0.44), (0.17, 0.05, 0.1), 0.03, M['metal'], rot=(0, sd*-0.6, 0), sub=0)
        sphere('earin', (sd * 0.62, -0.06, z + 0.62), (0.22, 0.05, 0.22), M['brown'], sub=0, rot=(0, sd*0.4, 0))
    # upper teeth strip along lip
    blockteeth('tu', 0, -0.2, z - 0.3, 0.5, 0.26, 15, 0.1, math.pi - 0.1, 0.11, 0.13, M['teeth'], True)
    # open mouth interior + support rods
    sphere('cavity', (0, -0.1, z - 0.4), (0.4, 0.3, 0.2), M['inside'], sub=1)
    for sd in (-1, 1):
        lathe('rod', (sd*0.43, -0.12, z - 0.3), (sd*0.43, -0.12, z - 0.78), [(0, 0.016), (1, 0.016)], M['metal'], seg=8, sub=0, e=0.2, n=4, up=(0, 1, 0))
    for rx_, ry_ in ((-0.3, -0.3), (0.3, -0.3), (-0.2, 0.05), (0.2, 0.05)):
        lathe('rod2', (rx_, ry_, z - 0.3), (rx_, ry_, z - 0.78), [(0, 0.03), (1, 0.03)], M['black'], seg=8, sub=0, e=0.2, n=4, up=(0, 1, 0))
    lathe('crossbar', (-0.3, -0.1, z - 0.45), (0.3, -0.1, z - 0.45), [(0, 0.03), (1, 0.03)], M['black'], seg=10, sub=0, e=0.2, n=4, up=(0, 1, 0))
    # lower jaw: big fur bowl, teeth on its rim
    sphere('jaw', (0, -0.3, z - 1.04), (0.9, 0.68, 0.34), M['fur'], seg=48, rings=24, sub=1, disp=0.008, rot=(-0.3,0,0))
    sphere('jawin', (0, -0.3, z - 0.64), (0.78, 0.58, 0.1), M['inside'], sub=1)
    blockteeth('tl', 0, -0.3, z - 0.58, 0.76, 0.52, 15, 0.05, math.pi - 0.05, 0.11, 0.14, M['teeth'], False)
    sphere('palate', (0, -0.14, z - 0.34), (0.26, 0.2, 0.05), M['red'], sub=1)
    sphere('endojaw', (0, -0.08, z - 0.5), (0.3, 0.22, 0.1), M['black'], sub=1)
    teeth('sp', 0, -0.12, z - 0.34, 0.3, 0.2, 12, 0.2, math.pi - 0.2, 0.09, True, M['metal'], 0.018)
    teeth('sp2', 0, -0.1, z - 0.58, 0.3, 0.2, 12, 0.2, math.pi - 0.2, 0.09, False, M['metal'], 0.018)
    # purple top hat
    lathe('hat', (0.0, 0.05, z + 0.6), (0.0, 0.05, z + 1.0), [(0, 0.32), (0.05, 0.32), (0.12, 0.21), (0.9, 0.2), (1, 0.21)], M['purple'], seg=40, sub=1, e=0.02, n=14)
    lathe('hatband', (0.0, 0.05, z + 0.68), (0.0, 0.05, z + 0.76), [(0, 0.215), (1, 0.215)], M['black'], seg=40, sub=0, e=0.3, n=5)
    return z

# ---------------------------------------------------------------- scene
def setup(res, samples, out):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'; sc.cycles.samples = samples; sc.cycles.device = 'CPU'
    sc.cycles.use_denoising = True
    sc.view_settings.view_transform = 'Standard'
    sc.render.resolution_x = int(900 * res); sc.render.resolution_y = int(1250 * res)
    sc.render.image_settings.file_format = 'PNG'
    w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True
    w.node_tree.nodes['Background'].inputs[0].default_value = (0.006, 0.006, 0.007, 1)
    # backdrop
    bpy.ops.mesh.primitive_plane_add(size=30, location=(0, 12, 0), rotation=(math.pi / 2, 0, 0))
    bd = bpy.context.object; bd.data.materials.append(mat('bd', (0.002, 0.002, 0.003, 1), 1.0, grime=0.8, scale=2))
    bpy.ops.mesh.primitive_plane_add(size=30, location=(0, 0, 0)); fl = bpy.context.object
    fl.data.materials.append(mat('fl', (0.012, 0.01, 0.008, 1), 0.7, grime=0.9, scale=3))
    def area(loc, energy, col, size, target=(0, 0, 1.5)):
        bpy.ops.object.light_add(type='AREA', location=loc); l = bpy.context.object
        l.data.energy = energy; l.data.color = col; l.data.size = size
        d = V(target) - V(loc); l.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    area((-3.5, -3, 2.5), 260, (0.45, 0.85, 0.3), 2.0)
    area((3.0, -3.5, 5.0), 600, (1, 0.7, 0.4), 1.5)
    area((-2.5, -3.5, 4.8), 800, (1, 0.58, 0.28), 1.0)
    area((3.5, -4, 2.0), 3, (0.8, 0.85, 1.0), 3)
    area((-3.5, 3, 3.5), 500, (0.7, 0.6, 1.0), 2.5)
    area((3.5, 3, 3.5), 150, (0.55, 0.62, 0.75), 2.5)

def camera(kind, view):
    cz = {'springbonnie': 1.85, 'foxy': 1.8, 'fredbear': 3.3}[kind]
    ang = {'front': 0, '34': 38}[view]
    dist = 18.5 if kind == 'fredbear' else 8.6
    loc = V((math.sin(math.radians(ang)) * dist * -1 * -1, -math.cos(math.radians(ang)) * dist, cz + 0.3))
    loc.x = math.sin(math.radians(ang)) * dist
    bpy.ops.object.camera_add(location=loc); c = bpy.context.object
    c.data.lens = 85; c.data.sensor_width = 36
    tgt = V((0, 0, cz)); c.rotation_euler = (tgt - loc).to_track_quat('-Z', 'Y').to_euler()
    bpy.context.scene.camera = c
    if kind == 'springbonnie' and view == 'front': c.data.shift_x = 0.0

def main():
    kind, out = sys.argv[1], sys.argv[2]
    samples = int(sys.argv[3]) if len(sys.argv) > 3 else 48
    res = float(sys.argv[4]) if len(sys.argv) > 4 else 0.6
    views = sys.argv[5].split(',') if len(sys.argv) > 5 else ['front']
    os.makedirs(out, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    make_mats(); body(kind)
    if kind == 'fredbear':
        bp = bpy.data.objects.new('bp', None); bpy.context.collection.objects.link(bp); bp.scale = (1.35, 1.35, 1.35)
        for o in list(bpy.data.objects):
            if o is not bp: o.parent = bp
    before = set(bpy.data.objects)
    {'springbonnie': head_bunny, 'foxy': head_fox, 'fredbear': head_fred}[kind]()
    emp = bpy.data.objects.new('headpivot', None); bpy.context.collection.objects.link(emp)
    emp.location = (0, 0, 2.75); hs = {'springbonnie': 0.95, 'foxy': 0.95, 'fredbear': 1.1}[kind]; emp.scale = (hs*1.0, hs, hs*1.0) if kind=='fredbear' else (hs, hs, hs); bpy.context.view_layer.update()
    for o in set(bpy.data.objects) - before - {emp}:
        o.parent = emp; o.matrix_parent_inverse = emp.matrix_world.inverted()
    emp.location.z += 2.45 - (1.72 + 0.25 * hs) + (2.12 if kind=='fredbear' else 0)
    if kind=='fredbear': emp.scale = (1.3, 1.3, 1.3)
    emp.rotation_euler = ({'springbonnie': 0.08, 'foxy': 0.05, 'fredbear': 0.04}[kind], 0, {'springbonnie': 0.1, 'foxy': -0.12, 'fredbear': 0.0}[kind])
    bow(0, -0.26 if kind != 'fredbear' else -0.98, 2.0 if kind != 'fredbear' else 3.02, 1.1 if kind != 'fredbear' else 1.25)
    setup(res, samples, out)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, f'{kind}.blend'))
    if '--glb' in sys.argv:
        for o in bpy.context.scene.objects:
            o.select_set(o.type == 'MESH' and o.name not in ('Plane', 'Plane.001'))
        bpy.ops.export_scene.gltf(filepath=os.path.join(out, f'{kind}.glb'), use_selection=True, export_apply=True)
    for v in views:
        for o in [o for o in bpy.data.objects if o.type == 'CAMERA']: bpy.data.objects.remove(o)
        camera(kind, v)
        bpy.context.scene.render.filepath = os.path.join(out, f'{kind}_{v}.png')
        bpy.ops.render.render(write_still=True)

main()
