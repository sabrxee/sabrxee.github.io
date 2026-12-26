using System;
using System.Collections.Generic;
using System.Reflection;
using OrbitalCoop.Core;
using UnityEngine;
using UnityEngine.Rendering;

namespace OrbitalCoop
{
    /// <summary>
    /// Stops the game from drawing what cannot be seen. KSP sends every part of every nearby ship to the graphics card several times a frame,
    /// once for the picture and again for each shadow layer, even when it is sealed in a fairing or smaller than a pixel.
    /// Picture quality settings are not touched. Anything uncertain is drawn as usual, and any error switches this off for good.
    /// </summary>
    [KSPAddon(KSPAddon.Startup.Flight, false)]
    public sealed class SmartDraw : MonoBehaviour
    {
        public static SmartDraw Current;
        /// <summary>Set while measuring, to compare with and without.</summary>
        public bool? Forced;
        public string Trouble; public int Skipped, Total;

        sealed class View
        {
            public Part Part; public readonly CullPart Cull = new CullPart(); public Component ShieldModule; public IAirstreamShield Shield; public Shell Kind;
            public Renderer[] Draw = new Renderer[0]; public ShadowCastingMode[] Shadow = new ShadowCastingMode[0];
            public bool Hidden, NoShadow; public int Seen;
            public Shell Now { get { return ShieldModule != null && Shield.ClosedAndLocked() ? Kind : Shell.None; } }
        }

        static readonly Action<Renderer, bool> Off = FindSwitch();
        readonly Dictionary<Part, View> _views = new Dictionary<Part, View>(); readonly List<View> _order = new List<View>(), _shells = new List<View>(), _group = new List<View>(), _sealed = new List<View>();
        readonly List<CullPart> _cull = new List<CullPart>(); readonly List<Renderer> _found = new List<Renderer>(); readonly HashSet<Transform> _roots = new HashSet<Transform>();
        CameraManager.CameraMode _flightMode; int _pass, _next; float _due; bool _on; float _oldReach = -1, _myReach; Transform _anchor; Vector3 _eye; float _fov;

        /// <summary>The engine's own "do not draw" switch. No other mod or the game uses it, so nothing gets mixed up.</summary>
        static Action<Renderer, bool> FindSwitch()
        {
            var p = typeof(Renderer).GetProperty("forceRenderingOff", BindingFlags.Public | BindingFlags.Instance);
            var set = p == null ? null : p.GetSetMethod();
            return set == null ? null : (Action<Renderer, bool>)Delegate.CreateDelegate(typeof(Action<Renderer, bool>), set);
        }

        void Start()
        {
            Current = this;
            try { _flightMode = Game.Named<CameraManager.CameraMode>("Flight"); if (Off == null) Fail("this version of the game engine has no switch for it", null); }
            catch (Exception e) { Fail("it could not start", e); }
        }
        void OnDestroy() { try { ShowAll(); } catch (Exception e) { Game.Error("putting parts back", e); } if (Current == this) Current = null; }
        void Fail(string why, Exception e) { Trouble = why; if (e != null) Game.Error("smart drawing is off, " + why, e); else Game.Log("smart drawing is off, " + why); }

        void LateUpdate()
        {
            if (Trouble != null) return;
            try
            {
                var cam = FlightCamera.fetch != null ? FlightCamera.fetch.mainCamera : null; var mode = CameraManager.Instance;
                var want = (Forced ?? Prefs.Get("smartDraw", 1) == 1) && cam != null && mode != null && mode.currentCameraMode == _flightMode;
                if (!want) { if (_on) ShowAll(); return; }
                _on = true;
                if (Opened() || Jumped(cam)) _due = 0;           // a fairing opened or the view changed ship: correct it this very frame
                RefreshSome();
                if (Time.unscaledTime < _due) return;
                _due = Time.unscaledTime + 0.2f;
                Pass(cam);
            }
            catch (Exception e) { try { ShowAll(); } catch (Exception e2) { Game.Error("putting parts back", e2); } Fail("something went wrong", e); }
        }

        bool Opened()
        {
            foreach (var s in _shells) if (s.Part == null || s.Now != s.Cull.Shell) return true;
            foreach (var v in _sealed) if (v.Part != null && !v.Part.ShieldedFromAirstream) return true;
            return false;
        }

        /// <summary>The view moved a lot in one step, by zoom, ship switch or lens. Measured from a ship, because the game moves its whole world around.</summary>
        bool Jumped(Camera cam)
        {
            var p = _anchor != null ? _anchor.InverseTransformPoint(cam.transform.position) : new Vector3(0, 0, 0); var d = p - _eye;
            return _anchor == null || d.x * d.x + d.y * d.y + d.z * d.z > 25f || Mathf.Abs(cam.fieldOfView - _fov) > 3f;
        }

        void Pass(Camera cam)
        {
            _pass++; _shells.Clear(); _sealed.Clear(); Skipped = Total = 0;
            var eye = cam.transform.position; float far = 0, height = float.MaxValue;
            var ships = FlightGlobals.VesselsLoaded; _anchor = null; _fov = cam.fieldOfView;
            _roots.Clear();
            foreach (var ship in ships) if (ship != null) foreach (var p in ship.parts) if (p != null) _roots.Add(p.transform);
            foreach (var ship in ships)
            {
                if (ship == null || ship.rootPart == null) continue;
                var frame = ship.rootPart.transform; _group.Clear(); _cull.Clear();
                foreach (var p in ship.parts)
                {
                    if (p == null) continue;
                    View v;
                    if (!_views.TryGetValue(p, out v)) { v = new View { Part = p }; Shields(v); _views.Add(p, v); _order.Add(v); Refresh(v, frame); }
                    v.Seen = _pass; v.Cull.Shielded = p.ShieldedFromAirstream; v.Cull.Shell = v.Now;
                    if (v.Cull.Shell == Shell.Bay && !Plugged(v)) v.Cull.Shell = Shell.LeakyBay;
                    _group.Add(v); _cull.Add(v.Cull);
                }
                var at = frame.InverseTransformPoint(eye); if (_anchor == null) { _anchor = frame; _eye = at; }
                Culling.Decide(_cull, at.x, at.y, at.z, cam.fieldOfView, cam.pixelHeight);
                var all = Box.Empty;
                foreach (var v in _group)
                {
                    v.Cull.Shell = v.Now;                        // what Opened compares with
                    Apply(v); all.Add(v.Cull.Box); Total++;
                    if (v.Hidden) Skipped++;
                    if (v.Cull.Sealed) _sealed.Add(v);
                    if (v.Kind != Shell.None) _shells.Add(v);
                }
                if (all.Valid) far = Mathf.Max(far, all.Distance(at.x, at.y, at.z) + all.Radius);
                if (!(ship.heightFromTerrain < 0)) height = Mathf.Min(height, ship.heightFromTerrain); else height = Mathf.Min(height, (float)ship.altitude);
            }
            for (var i = _order.Count - 1; i >= 0; i--)
            {
                var v = _order[i]; if (v.Part != null && v.Seen == _pass) continue;
                if (v.Part != null) Show(v);
                _views.Remove(v.Part); _order.RemoveAt(i);       // a destroyed part still works as a key
            }
            Shadows(Culling.ShadowReach(height, far, _oldReach >= 0 && QualitySettings.shadowDistance == _myReach ? _oldReach : QualitySettings.shadowDistance));
        }

        /// <summary>High above the ground only ships catch shadows, so the shadow map is spent on them alone. That makes them sharper, not coarser.</summary>
        void Shadows(float reach)
        {
            if (_oldReach >= 0 && QualitySettings.shadowDistance != _myReach) _oldReach = -1;       // something else chose a value since: respect it
            if (reach <= 0 || Prefs.Get("fpsGuard", 0) == 1) { if (_oldReach >= 0) { QualitySettings.shadowDistance = _oldReach; _oldReach = -1; } return; }
            if (_oldReach < 0) _oldReach = QualitySettings.shadowDistance; else if (Mathf.Abs(reach - _myReach) < _myReach * 0.1f && reach <= _myReach) return;
            QualitySettings.shadowDistance = reach * 1.05f; _myReach = QualitySettings.shadowDistance;
        }

        static void Shields(View v)
        {
            foreach (var s in v.Part.GetComponents<IAirstreamShield>())
            {
                var c = s as Component; if (c == null) continue;
                v.Shield = s; v.ShieldModule = c;
                var bay = s as ModuleCargoBay;
                // Only bays with doors, closed at every end. A tube without doors is just a tube.
                v.Kind = bay != null ? (HasDoors(v.Part) ? Shell.Bay : Shell.LeakyBay) : s is ModuleProceduralFairing ? Shell.Fairing : Shell.Unknown;
                if (v.Kind == Shell.LeakyBay || v.Kind == Shell.Unknown) break;
            }
        }
        static bool HasDoors(Part p) { return p.GetComponent<ModuleAnimateGeneric>() != null; }

        /// <summary>True when something at least as wide closes both ends of a cargo bay.</summary>
        bool Plugged(View bay)
        {
            var b = bay.Cull.Box; var ends = 0;
            foreach (var n in bay.Part.attachNodes)
            {
                if (n.id != "top" && n.id != "bottom") continue;
                View o; if (n.attachedPart == null || !_views.TryGetValue(n.attachedPart, out o) || !o.Cull.Box.Valid) return false;
                var c = o.Cull.Box; float dx = Math.Abs(c.X0 + c.X1 - b.X0 - b.X1), dy = Math.Abs(c.Y0 + c.Y1 - b.Y0 - b.Y1), dz = Math.Abs(c.Z0 + c.Z1 - b.Z0 - b.Z1); var most = Math.Max(dx, Math.Max(dy, dz));
                if (dx < most && !Covers(c.X0, c.X1, b.X0, b.X1) || dy < most && !Covers(c.Y0, c.Y1, b.Y0, b.Y1) || dz < most && !Covers(c.Z0, c.Z1, b.Z0, b.Z1)) return false;
                ends++;
            }
            return ends == 2;
        }
        static bool Covers(float a0, float a1, float b0, float b1) { var slack = (b1 - b0) * 0.03f; return a0 <= b0 + slack && a1 >= b1 - slack; }

        /// <summary>Looks at a few parts a frame, so moving arms, new models and repainted parts are noticed within about two seconds.</summary>
        void RefreshSome()
        {
            for (var n = _order.Count / 120 + 1; n > 0 && _order.Count > 0; n--)
            {
                _next = (_next + 1) % _order.Count; var v = _order[_next];
                if (v.Part != null && v.Part.vessel != null && v.Part.vessel.rootPart != null) { Refresh(v, v.Part.vessel.rootPart.transform); Apply(v); }
            }
        }

        void Refresh(View v, Transform frame)
        {
            Show(v); _found.Clear(); var box = Box.Empty; var clear = false; var home = v.Part.transform;
            foreach (var r in v.Part.GetComponentsInChildren<Renderer>(true))
            {
                // Small parts hang under their parent's object, so only take what is really this part's own.
                var t = r.transform; while (t != null && t != home && !_roots.Contains(t)) t = t.parent;
                if (t != home) continue;
                Bounds b;
                if (r is MeshRenderer) { var f = r.GetComponent<MeshFilter>(); if (f == null || f.sharedMesh == null) continue; b = f.sharedMesh.bounds; }
                else if (r is SkinnedMeshRenderer) { b = r.bounds; if (v.Kind == Shell.Bay) clear = true; }     // a loose world-space box: safe for size, too loose to prove a seal
                else continue;                                   // smoke, flames, trails and lines are left alone
                var m = r.sharedMaterial;
                if (m == null || m.renderQueue >= 3000) { if (r.enabled && r.gameObject.activeInHierarchy) clear = true; continue; }        // glass and engine plumes are left alone too
                _found.Add(r);
                if (!r.enabled || !r.gameObject.activeInHierarchy) continue;
                var skinned = r is SkinnedMeshRenderer;
                Vector3 lo = b.min, hi = b.max;
                for (var i = 0; i < 8; i++) { var p = new Vector3((i & 1) == 0 ? lo.x : hi.x, (i & 2) == 0 ? lo.y : hi.y, (i & 4) == 0 ? lo.z : hi.z); p = frame.InverseTransformPoint(skinned ? p : r.transform.TransformPoint(p)); box.Add(p.x, p.y, p.z); }
            }
            v.Draw = _found.ToArray(); v.Shadow = new ShadowCastingMode[v.Draw.Length];
            for (var i = 0; i < v.Draw.Length; i++) v.Shadow[i] = v.Draw[i].shadowCastingMode;
            v.Cull.Box = box;
            if (clear && v.Kind == Shell.Bay) v.Kind = Shell.LeakyBay;       // a shell with a window can be looked into
        }

        static void Apply(View v)
        {
            if (v.Hidden != v.Cull.Hidden) { v.Hidden = v.Cull.Hidden; foreach (var r in v.Draw) if (r != null) Off(r, v.Hidden); }
            if (v.NoShadow != v.Cull.NoShadow) { v.NoShadow = v.Cull.NoShadow; for (var i = 0; i < v.Draw.Length; i++) if (v.Draw[i] != null && v.Shadow[i] != ShadowCastingMode.ShadowsOnly) v.Draw[i].shadowCastingMode = v.NoShadow ? ShadowCastingMode.Off : v.Shadow[i]; }
        }
        static void Show(View v)
        {
            if (v.Hidden) foreach (var r in v.Draw) if (r != null) Off(r, false);
            if (v.NoShadow) for (var i = 0; i < v.Draw.Length; i++) if (v.Draw[i] != null && v.Shadow[i] != ShadowCastingMode.ShadowsOnly) v.Draw[i].shadowCastingMode = v.Shadow[i];
            v.Hidden = v.NoShadow = false;
        }

        void ShowAll()
        {
            foreach (var v in _order) Show(v);
            if (_oldReach >= 0 && QualitySettings.shadowDistance == _myReach) QualitySettings.shadowDistance = _oldReach;
            _oldReach = -1; _views.Clear(); _order.Clear(); _shells.Clear(); _sealed.Clear(); _on = false; _due = 0; Skipped = Total = 0;
        }
    }
}
