// Flies thousands of random ships through staging, explosions, bay doors, repaints and camera changes using the real SmartDraw.cs.
// After every frame: anything whose cover is open is drawn, small and glass things are never confused, and switching off restores all.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Reflection;
using OrbitalCoop;
using UnityEngine;
using UnityEngine.Rendering;

const BindingFlags F = BindingFlags.NonPublic | BindingFlags.Instance;
void Call(SmartDraw s, string m) => typeof(SmartDraw).GetMethod(m, F).Invoke(s, null);
void Check(bool ok, string what) { if (!ok) throw new Exception(what); }
var all = new List<Renderer>(); var shadow = new Dictionary<Renderer, ShadowCastingMode>(); Random r = null; long hiddenSeen = 0, frames = 0;

Renderer Rend(Part p, float size, int queue = 2000)
{
    var g = new GameObject(p.transform); g.transform.At = p.transform.At; var b = new Bounds { min = new(-size, -size, -size), max = new(size, size, size) };
    Renderer x; if (r.Next(8) == 0) { x = g.Add(new SkinnedMeshRenderer()); x.bounds = new Bounds { min = g.transform.At + b.min, max = g.transform.At + b.max }; } else { x = g.Add(new MeshRenderer()); g.Add(new MeshFilter { sharedMesh = new Mesh { bounds = b } }); }
    x.sharedMaterial.renderQueue = queue; x.shadowCastingMode = (ShadowCastingMode)r.Next(4); all.Add(x); shadow[x] = x.shadowCastingMode; return x;
}
Part MakePart(Vessel v, Vector3 at, float size, Part host = null)
{
    var g = new GameObject(host?.transform); g.transform.At = at; var p = g.Add(new Part { vessel = v }); v.parts.Add(p); if (v.rootPart is null) v.rootPart = p;
    for (var i = r.Next(1, 4); i > 0; i--) Rend(p, size, r.Next(6) == 0 ? 3000 : 2000); return p;
}
Vessel Ship(float away)
{
    var v = new GameObject().Add(new Vessel { heightFromTerrain = r.Next(2) == 0 ? -1 : 50, altitude = r.Next(2) == 0 ? 100 : 200000 }); var y = 0f;
    for (var i = r.Next(2, 9); i > 0; i--) { var p = MakePart(v, new(away, y -= 3, 0), 1.5f); if (r.Next(3) == 0) MakePart(v, new(away + 2, y, 0), .3f, p); }
    if (r.Next(2) == 0) { var f = MakePart(v, new(away, 2, 0), 1.5f); f.G.Add(new ModuleProceduralFairing()); for (var i = r.Next(1, 6); i > 0; i--) MakePart(v, new(away, 4 + i, 0), .8f).Shielded = true; }
    if (r.Next(2) == 0)
    {
        var b = MakePart(v, new(away, y -= 3, 0), 1.5f); if (r.Next(4) > 0) b.G.Add(new ModuleAnimateGeneric()); b.G.Add(new ModuleCargoBay());
        var low = MakePart(v, new(away, y - 3, 0), r.Next(3) == 0 ? .5f : 1.5f); b.attachNodes.Add(new AttachNode { id = "top", attachedPart = v.parts[0] }); b.attachNodes.Add(new AttachNode { id = "bottom", attachedPart = r.Next(4) == 0 ? null : low });
        MakePart(v, new(away, y, 0), .4f, b).Shielded = true;
    }
    FlightGlobals.VesselsLoaded.Add(v); return v;
}
void Restored(string when) { foreach (var x in all) if (!x.Dead) { Check(x.On, "left invisible " + when); Check(x.shadowCastingMode == shadow[x], "shadow not put back " + when); } }

var clock = Stopwatch.StartNew(); var seconds = args.Length > 0 ? double.Parse(args[0]) : 20; var seed = args.Length > 1 ? int.Parse(args[1]) : 1; var games = 0;
for (; clock.Elapsed.TotalSeconds < seconds; seed++, games++)
{
    r = new Random(seed); all.Clear(); shadow.Clear(); FlightGlobals.VesselsLoaded.Clear(); Game.Errors.Clear(); Prefs.V.Clear(); QualitySettings.shadowDistance = 5000;
    try
    {
        for (var i = r.Next(1, 4); i > 0; i--) Ship(i == 1 ? 0 : r.Next(20, 3000));
        var cg = new GameObject(); cg.transform.At = new(0, 0, 25); FlightCamera.fetch = cg.Add(new FlightCamera()); FlightCamera.fetch.mainCamera = cg.Add(new Camera()); CameraManager.Instance = cg.Add(new CameraManager());
        var s = new GameObject().Add(new SmartDraw()); Call(s, "Start"); Check(s.Trouble == null, "did not start: " + s.Trouble);
        for (var k = 0; k < 150; k++, frames++)
        {
            Time.unscaledTime += .02f; var ships = FlightGlobals.VesselsLoaded; var v = ships.Count > 0 ? ships[r.Next(ships.Count)] : null; var p = v?.parts.Count > 0 ? v.parts[r.Next(v.parts.Count)] : null;
            switch (p is null ? 99 : r.Next(40))
            {
                case 0: p.G.Destroy(); foreach (var w in ships.ToArray()) { w.parts.RemoveAll(o => o.Dead); if (w.rootPart is null || w.rootPart.Dead) w.rootPart = w.parts.FirstOrDefault(); if (w.rootPart is null) { ships.Remove(w); w.G.Destroy(); } } break;   // explosion
                case 1: { var n = new GameObject().Add(new Vessel()); foreach (var o in v.parts.Skip(v.parts.Count / 2).ToArray()) { v.parts.Remove(o); n.parts.Add(o); o.vessel = n; o.Shielded = false; } if (n.parts.Count == 0) break; n.rootPart = n.parts[0]; if (!v.parts.Contains(v.rootPart)) v.rootPart = v.parts.FirstOrDefault(); if (v.rootPart is null) ships.Remove(v); ships.Add(n); break; }   // staging
                case 2: case 3: foreach (var o in v.parts) { foreach (var m in o.G.Parts.OfType<ModuleCargoBay>()) m.Shut = !m.Shut; } break;
                case 4: foreach (var o in v.parts) { foreach (var m in o.G.Parts.OfType<ModuleProceduralFairing>()) m.Shut = false; o.Shielded = false; } break;
                case 5: Rend(p, 1); break;
                case 6: { var x = p.GetComponentsInChildren<Renderer>(true).FirstOrDefault(); if (x is null) break; x.sharedMaterial.renderQueue = x.sharedMaterial.renderQueue == 2000 ? 3000 : 2000; break; }
                case 7: { var x = p.GetComponentsInChildren<Renderer>(true); if (x.Length > 1 && x[0].G != p.G) x[0].G.Destroy(); break; }
                case 8: CameraManager.Instance.currentCameraMode = (CameraManager.CameraMode)r.Next(3); break;
                case 9: Prefs.V["smartDraw"] = r.Next(2); break;
                case 10: s.Forced = new bool?[] { null, true, false }[r.Next(3)]; break;
                case 11: cg.transform.At = new(r.Next(-5, 5), r.Next(-10, 10), new[] { 0, 3, 25, 400, 5000 }[r.Next(5)]); break;
                case 12: QualitySettings.shadowDistance = r.Next(100, 9000); break;
                case 13: p.G.Active = !p.G.Active; break;
                case 14: Ship(r.Next(10, 2000)); break;
                case 15: ships.Remove(v); break;     // unloaded while still existing
            }
            Call(s, "LateUpdate"); Check(s.Trouble == null, "stopped: " + s.Trouble + " " + string.Join(" ", Game.Errors));
            var on = (s.Forced ?? Prefs.Get("smartDraw", 1) == 1) && CameraManager.Instance.currentCameraMode == CameraManager.CameraMode.Flight;
            if (!on) { Restored("while off"); continue; }
            var eye = cg.transform.At;
            foreach (var w in ships) foreach (var o in w.parts)
            {
                var closed = w.parts.Any(q => q.G.Parts.OfType<IAirstreamShield>().Any(m => m.ClosedAndLocked())); var d = o.transform.At - eye; var near = Math.Sqrt(d.x * d.x + d.y * d.y + d.z * d.z) < 150;
                foreach (var x in o.G.transform.Kids.SelectMany(q => q.G.Parts.OfType<Renderer>())) if (!x.On) { hiddenSeen++; Check(!near || closed && o.Shielded, $"hid a part in plain sight, frame {k}, shielded {o.Shielded}, closed {closed}, at {o.transform.At.x} {o.transform.At.y}, eye {eye.x} {eye.y} {eye.z}, seen by a ship {ships.Count}"); }
            }
        }
        Call(s, "OnDestroy"); Restored("at the end"); Check(Game.Errors.Count == 0, string.Join(" ", Game.Errors));
    }
    catch (Exception e) { Console.WriteLine("FAIL seed " + seed + ": " + (e.InnerException ?? e)); return 1; }
}
Console.WriteLine($"pass  {games} random flights, {frames} frames, {hiddenSeen} hidden pieces checked");
return hiddenSeen > 0 ? 0 : 1;
