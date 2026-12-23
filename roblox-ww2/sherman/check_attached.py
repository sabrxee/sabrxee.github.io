"""Flags geometry that floats: every loose piece must touch something that leads back to the hull.
Run after build.py:  python3 check_attached.py"""
import bpy, bmesh, os, sys
from mathutils import Vector
from mathutils.bvhtree import BVHTree
bpy.ops.wm.open_mainfile(filepath=os.path.join(os.path.dirname(os.path.abspath(__file__)), "out", "sherman.blend"))
TOL = .004
isl = []   # (part, verts, bvh, lo, hi)
for o in bpy.data.objects:
    if o.type != 'MESH' or o.name in ("Projectile", "Casing", "Primer"): continue
    bm = bmesh.new(); bm.from_mesh(o.data); bm.transform(o.matrix_world)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    seen = set()
    for v in bm.verts:
        if v in seen: continue
        stack, vs, fs = [v], [], set(); seen.add(v)
        while stack:
            a = stack.pop(); vs.append(a); fs.update(a.link_faces)
            for e in a.link_edges:
                b = e.other_vert(a)
                if b not in seen: seen.add(b); stack.append(b)
        if not fs: continue
        idx = {a: i for i, a in enumerate(vs)}
        co = [a.co.copy() for a in vs]
        polys = [[idx[a] for a in f.verts] for f in fs]
        pts = co + [sum((co[i] for i in p), Vector()) / 3 for p in polys]
        lo = Vector(map(min, zip(*co))); hi = Vector(map(max, zip(*co)))
        isl.append((o.name, pts, BVHTree.FromPolygons(co, polys), lo, hi))
    bm.free()

def inside(p, t):
    n, o, d = 0, p.copy(), Vector((.5773, .5771, .5776))
    while True:
        hit = t.ray_cast(o, d)[0]
        if hit is None: return n % 2 == 1
        n += 1; o = hit + d * 1e-5

def touching(a, b):
    if any(a[3][i] > b[4][i] + TOL or b[3][i] > a[4][i] + TOL for i in range(3)): return False
    if a[2].overlap(b[2]): return True
    for x, y in ((a, b), (b, a)):
        if any(y[2].find_nearest(p, TOL)[0] is not None for p in x[1]): return True
        if inside(x[1][0], y[2]): return True
    return False

root = max((i for i in range(len(isl)) if isl[i][0] == "Hull"), key=lambda i: (isl[i][4] - isl[i][3]).length)
done, todo, rest = {root}, [root], set(range(len(isl))) - {root}
while todo:
    a = todo.pop()
    for b in [b for b in rest if touching(isl[a], isl[b])]:
        rest.discard(b); done.add(b); todo.append(b)
print("pieces", len(isl), "floating", len(rest))
from collections import Counter
print(dict(Counter(isl[i][0] for i in rest)))
for i in sorted(rest, key=lambda i: isl[i][0])[:int(os.environ.get("SHOW", 40))]:
    c = (isl[i][3] + isl[i][4]) / 2
    print(f"  {isl[i][0]:20s} at ({c.x:.2f}, {c.y:.2f}, {c.z:.2f}) size {tuple(round(v, 3) for v in isl[i][4] - isl[i][3])}")
