#!/usr/bin/env python3
"""Resolve modlist.json against a CKAN-meta checkout into an exact lockfile.
usage: lock.py <CKAN-meta dir> <modlist.json> <out.json>"""
import json, glob, os, re, sys, functools
meta, listf, out = sys.argv[1:4]
cfg = json.load(open(listf)); KSP = cfg["ksp"]; OLD = set(cfg.get("allow_older_ksp", []))
prefer = [m for g in cfg["mods"].values() for m in g]; group = {m: g for g, l in cfg["mods"].items() for m in l}

def cmpstr(a, b):  # CKAN/Debian-style: alternate non-digit and digit runs
    while a or b:
        x, y = re.match(r"\D*", a)[0], re.match(r"\D*", b)[0]
        if x != y:
            k = lambda s: [(c != ".", c) for c in s]   # '.' sorts lowest
            if not x or not y: return -1 if not x else 1
            return -1 if k(x) < k(y) else 1
        a, b = a[len(x):], b[len(y):]
        x, y = re.match(r"\d*", a)[0], re.match(r"\d*", b)[0]
        if int(x or 0) != int(y or 0): return -1 if int(x or 0) < int(y or 0) else 1
        a, b = a[len(x):], b[len(y):]
    return 0
def split(v):
    m = re.match(r"(\d+):(.*)", str(v)); return (int(m[1]), m[2]) if m else (0, str(v))
def vcmp(a, b):
    (ea, a), (eb, b) = split(a), split(b)
    return (ea > eb) - (ea < eb) or cmpstr(a, b)
def tup(v): return [int(x) for x in str(v).split(".")]
def ksp_ok(d):
    if d["identifier"] in OLD: return True
    k = tup(KSP); lo, hi = d.get("ksp_version_min"), d.get("ksp_version_max"); e = d.get("ksp_version")
    if e and e != "any": lo = hi = e
    if lo and lo != "any" and k[:len(tup(lo))] < tup(lo): return False
    if hi and hi != "any" and k[:len(tup(hi))] > tup(hi): return False
    return True
def sat(ver, r):
    if "version" in r and vcmp(ver, r["version"]): return False
    if "min_version" in r and vcmp(ver, r["min_version"]) < 0: return False
    if "max_version" in r and vcmp(ver, r["max_version"]) > 0: return False
    return True

mods, prov = {}, {}
for f in glob.glob(meta + "/*/*.ckan"):
    d = json.load(open(f))
    if d.get("kind", "package") in ("metapackage", "dlc") or not ksp_ok(d): continue
    if d.get("release_status", "stable") != "stable" and d["identifier"] not in prefer: continue
    mods.setdefault(d["identifier"], []).append(d)
for i, l in mods.items():
    l.sort(key=functools.cmp_to_key(lambda a, b: -vcmp(a["version"], b["version"])))
    for p in l[0].get("provides", []): prov.setdefault(p, []).append(i)

chosen, why, errs = {}, {}, []
def provided(name, r):
    if name in chosen: return sat(chosen[name]["version"], r)
    return any(name in d.get("provides", []) for d in chosen.values())
def need(r, parent):
    alts = r.get("any_of") or [r]
    if any(provided(a["name"], a) for a in alts): return
    for a in alts:                                   # explicit choices win over defaults
        n = a["name"]; c = [n] if n in mods else sorted(prov.get(n, []), key=lambda i: (i not in prefer, i))
        c = [i for i in c if i != "Harmony"]
        if len(c) > 1 and c[0] not in prefer: print(f"note: {n} for {parent}: picked {c[0]} of {c}")
        for i in c[:1]:
            for d in mods[i]:
                if i != n or sat(d["version"], a):
                    if i in chosen and chosen[i] is not d: errs.append(f"{parent} wants {a}, have {chosen[i]['version']}")
                    chosen[i] = d; why[i] = parent; return
    errs.append(f"unsatisfied: {parent} -> {[a['name'] for a in alts]}")
for m in prefer: need({"name": m}, "pack")
while True:
    before = set(chosen)
    for d in list(chosen.values()):
        for r in d.get("depends", []): need(r, d["identifier"])
    if set(chosen) == before: break
for i, d in chosen.items():
    for r in d.get("conflicts", []):
        for a in r.get("any_of") or [r]:
            for j, e in chosen.items():
                if j != i and ((j == a["name"] and sat(e["version"], a)) or a["name"] in e.get("provides", [])):
                    errs.append(f"CONFLICT {i} x {j} ({a})")
if errs: print("\n".join(sorted(set(errs)))); sys.exit(1)
MIRRORS = json.load(open(os.path.join(os.path.dirname(os.path.abspath(sys.argv[2])), "mirrors.json")))
keep = ("identifier", "name", "abstract", "version", "download", "download_size", "download_hash", "license", "install", "install_size", "resources")
L = []
for i, d in sorted(chosen.items()):
    e = {k: d[k] for k in keep if k in d}
    if isinstance(e["download"], str): e["download"] = [e["download"]]
    extra = MIRRORS.get(e["identifier"])        # byte-identical copies, checked against the same SHA-256
    if extra and extra not in e["download"]: e["download"].insert(0, extra)
    e["group"] = group.get(i, "Libraries"); e["required_by"] = why[i]
    if e.get("resources"): e["resources"] = {k: v for k, v in e["resources"].items() if k in ("homepage", "repository", "spacedock")}
    L.append(e)
json.dump({"ksp": KSP, "mods": L}, open(out, "w"), indent=1)
u = {e["download"][0]: e.get("download_size", 0) for e in L}
print(f"{len(L)} modules, {len(u)} downloads, {sum(u.values())/1e9:.2f} GB down, {sum(e.get('install_size',0) for e in L)/1e9:.2f} GB on disk")
