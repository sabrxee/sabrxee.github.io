using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using OrbitalCoop.Core;
using UnityEngine;

namespace OrbitalCoop
{
    /// <summary>Lets the shared-build engine read and replace the craft in the real editor.</summary>
    sealed class KspEditor : IEditor
    {
        readonly HashSet<uint> _touched = new HashSet<uint>();
        readonly EditorScreen _partsScreen = Game.Named<EditorScreen>("Parts");
        bool _dirty = true;
        float _quietSince, _nextLook; int _loadFrame; float _loadTime; Craft _loading; float[] _view; string _failure;

        static ShipConstruct Ship { get { return EditorLogic.fetch == null ? null : EditorLogic.fetch.ship; } }
        public string Facility { get { return EditorDriver.editorFacility.ToString(); } }
        public HashSet<uint> Touched { get { return _touched; } }
        public void ClearTouched() { _touched.Clear(); }
        public void Notify(string text) { Game.Say(text); Game.Log(text); }

        // ---- noticing changes

        public void MarkDirty() { _dirty = true; }
        public bool Dirty { get { return _dirty && Time.realtimeSinceStartup >= _nextLook; } }

        public void Touch(Part p)
        {
            if (p == null) return;
            foreach (var x in WithTwins(p)) _touched.Add(x.craftID);
            _dirty = true;
        }

        public void TouchAll() { var s = Ship; if (s != null) foreach (var p in s.parts) if (p != null) _touched.Add(p.craftID); _dirty = true; }

        /// <summary>Call once per frame before the session runs.</summary>
        public void Watch()
        {
            var busy = Input.GetMouseButton(0) || Input.GetMouseButton(1) || Input.GetMouseButton(2);
            if (busy) _quietSince = Time.realtimeSinceStartup;
            if (Input.GetMouseButtonDown(0) || Input.GetMouseButtonDown(1)) Touch(UnderCursor());
            // Not every tweak raises an event, so look once after the player has clicked or typed something.
            if (Input.GetMouseButtonUp(0) || Input.GetMouseButtonUp(1) || (Input.anyKeyDown && !busy)) _dirty = true;
            if (EditorLogic.SelectedPart != null) Touch(EditorLogic.SelectedPart);
        }

        public bool Idle
        {
            get
            {
                var e = EditorLogic.fetch;
                return e != null && e.ship != null && EditorLogic.SelectedPart == null && e.editorScreen == _partsScreen
                    && Time.realtimeSinceStartup - _quietSince > 0.25f && !OpenMenus().Any() && !e.AnyTextFieldHasFocus();
            }
        }

        static IEnumerable<Part> OpenMenus()
        {
            var c = UIPartActionController.Instance;
            if (c == null || c.windows == null) yield break;
            foreach (var w in c.windows) if (w != null && w.part != null) yield return w.part;
        }

        public HashSet<uint> Held
        {
            get
            {
                var h = new HashSet<uint>();
                var s = EditorLogic.SelectedPart;
                if (s != null) foreach (var t in WithTwins(s)) AddTree(t, h);
                foreach (var m in OpenMenus()) foreach (var t in WithTwins(m)) h.Add(t.craftID);
                return h;
            }
        }

        static IEnumerable<Part> WithTwins(Part p)
        {
            yield return p;
            if (p.symmetryCounterparts != null) foreach (var t in p.symmetryCounterparts) if (t != null) yield return t;
        }

        static void AddTree(Part p, HashSet<uint> into)
        {
            var todo = new Stack<Part>(); todo.Push(p);
            while (todo.Count > 0)
            {
                var x = todo.Pop();
                if (x == null || !into.Add(x.craftID) || x.children == null) continue;
                foreach (var c in x.children) todo.Push(c);
            }
        }

        public static Part UnderCursor()
        {
            if (Mouse.HoveredPart != null) return Mouse.HoveredPart;
            var e = EditorLogic.fetch; RaycastHit hit;
            if (e == null || e.ship == null || Camera.main == null || !Physics.Raycast(Camera.main.ScreenPointToRay(Input.mousePosition), out hit)) return null;
            var part = hit.transform.GetComponentInParent<Part>();
            return part != null && e.ship.parts.Contains(part) ? part : null;
        }

        // ---- reading the craft

        public string Capture(ICollection<uint> known, Func<uint> newId)
        {
            var s = Ship;
            _dirty = false;
            if (s == null || s.parts == null || s.parts.Count == 0) return null;
            var clock = Stopwatch.StartNew();
            // The game numbers parts from a counter that starts the same on every computer, and copies keep their
            // original's number. Give every new part one that is unique between players.
            var seen = new HashSet<uint>();
            foreach (var p in s.parts)
            {
                if (p == null) return null;
                if (known.Contains(p.craftID) && seen.Add(p.craftID)) continue;
                p.craftID = newId();
                seen.Add(p.craftID);
                _touched.Add(p.craftID);
            }
            var text = s.SaveShip().ToString();
            // Big craft take longer to read. Look less often rather than stutter.
            _nextLook = Time.realtimeSinceStartup + Mathf.Clamp((float)clock.Elapsed.TotalSeconds * 20f, 0.2f, 5f);
            return text;
        }

        public void BackupOwnCraft()
        {
            var s = Ship;
            if (s == null || s.parts == null || s.parts.Count == 0) return;
            try
            {
                var name = string.IsNullOrEmpty(s.shipName) ? "Untitled" : s.shipName;
                foreach (var c in Path.GetInvalidFileNameChars()) name = name.Replace(c, '_');
                var dir = Path.Combine(Game.Root, "saves/" + HighLogic.SaveFolder + "/Ships/" + Facility);
                Directory.CreateDirectory(dir);
                name += " (before co-op " + DateTime.Now.ToString("HH.mm.ss") + ")";
                s.SaveShip().Save(Path.Combine(dir, name + ".craft"));
                Notify("Your own craft was saved as \"" + name + "\"");
            }
            catch (Exception e) { Game.Error("backing up the craft", e); }
        }

        // ---- replacing the craft

        public void BeginLoad(Craft craft)
        {
            _loading = craft; _failure = null; _loadFrame = Time.frameCount; _loadTime = Time.realtimeSinceStartup;
            try
            {
                var file = Path.Combine(Game.Data, "shared.craft");
                File.WriteAllText(file, craft.ToText());
                _view = View(null);
                EditorLogic.LoadShipFromFile(file);
            }
            catch (Exception e) { _failure = e.Message; Game.Error("loading the shared craft", e); }
        }

        public bool? LoadFinished
        {
            get
            {
                if (_failure != null) return false;
                if (Time.frameCount < _loadFrame + 3) return null;
                var s = Ship;
                if (s == null || s.parts == null || s.parts.Count != _loading.Order.Count || s.parts.Any(p => p == null))
                    return Time.realtimeSinceStartup - _loadTime > 15f ? false : (bool?)null;
                // Parts come back in file order. Pin the shared IDs to them, whatever numbers the game chose.
                for (var i = 0; i < s.parts.Count; i++)
                {
                    var id = _loading.Order[i];
                    var want = _loading.Parts[id].Get("part");
                    if (s.parts[i].partInfo == null || s.parts[i].partInfo.name.Replace('_', '.') != want.Substring(0, want.IndexOf('_')))
                    {
                        Game.Log("part " + i + " came back as " + (s.parts[i].partInfo == null ? "nothing" : s.parts[i].partInfo.name) + ", expected " + want);
                        return false;
                    }
                    s.parts[i].craftID = id;
                }
                View(_view);
                _dirty = false;
                return true;
            }
        }

        /// <summary>Loading re-centres the camera, which would be maddening every time a friend adds a strut. Remember it, put it back.</summary>
        static float[] View(float[] restore)
        {
            var list = new List<float>();
            var cam = EditorLogic.fetch.editorCamera;
            if (cam == null) return null;
            foreach (var c in new MonoBehaviour[] { cam.GetComponent<VABCamera>(), cam.GetComponent<SPHCamera>() })
            {
                if (c == null) continue;
                foreach (var f in c.GetType().GetFields(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.DeclaredOnly).OrderBy(f => f.Name, StringComparer.Ordinal))
                {
                    if (f.FieldType != typeof(float) || f.IsInitOnly || f.Name.StartsWith("m") || f.Name.StartsWith("init")) continue;     // skip min*, max*, mouse*, initial*
                    if (restore != null && list.Count < restore.Length) f.SetValue(c, restore[list.Count]);
                    list.Add((float)f.GetValue(c));
                }
            }
            return list.ToArray();
        }
    }
}
