using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using KSP.UI.Screens;
using OrbitalCoop.Core;
using UnityEngine;

namespace OrbitalCoop
{
    /// <summary>Shared building in the VAB and SPH. Until you share or join, the hangar is yours alone.</summary>
    [KSPAddon(KSPAddon.Startup.EditorAny, false)]
    public sealed class CoopEditor : MonoBehaviour
    {
        readonly Dictionary<Guid, SessionInfo> _offers = new Dictionary<Guid, SessionInfo>();
        readonly Dictionary<Part, string> _marked = new Dictionary<Part, string>();
        readonly Queue<byte[]> _inbox = new Queue<byte[]>();
        KspEditor _ed; Wire _wire; Session _s; Panel _panel; ApplicationLauncherButton _button; Texture2D _icon;
        bool _open = true, _blocking, _sessionLocks; string _note = ""; Color _noteColor = Theme.Dim; int _markVersion = -1;
        Part.HighlightType _always; ControlTypes _pickLocks, _undoLock; Dictionary<uint, string> _shownLocks;
        const string PickLock = "OrbitalCoop_Pick", UndoLock = "OrbitalCoop_Undo";

        void Start()
        {
            try
            {
                Luna.Hook();
                _ed = new KspEditor();
                _wire = new Wire(Luna.Send, BitConverter.ToUInt64(Guid.NewGuid().ToByteArray(), 0));
                _always = Game.Named<Part.HighlightType>("AlwaysOn");
                _pickLocks = Game.Locks("EDITOR_PAD_PICK_PLACE", "EDITOR_PAD_PICK_COPY", "EDITOR_GIZMO_TOOLS", "EDITOR_ROOT_REFLOW");
                _undoLock = Game.Locks("EDITOR_UNDO_REDO");
                _panel = new Panel(76021, "editor", 330, Game.Locks("EDITOR_LOCK", "EDITOR_ICON_HOVER", "EDITOR_ICON_PICK", "EDITOR_PAD_PICK_PLACE", "EDITOR_PAD_PICK_COPY", "CAMERACONTROLS"));
                Luna.Received += Queue;
                GameEvents.onEditorShipModified.Add(ShipChanged);
                GameEvents.onEditorScreenChange.Add(ScreenChanged);
                GameEvents.onPartActionUIDismiss.Add(MenuClosed);
                GameEvents.onGUIApplicationLauncherReady.Add(AddButton);
                AddButton();
                _open = Prefs.Get("editorOpen", 1) == 1;
            }
            catch (Exception e) { Game.Error("starting shared building", e); enabled = false; }
        }

        void OnDestroy()
        {
            Luna.Received -= Queue;
            GameEvents.onEditorShipModified.Remove(ShipChanged);
            GameEvents.onEditorScreenChange.Remove(ScreenChanged);
            GameEvents.onPartActionUIDismiss.Remove(MenuClosed);
            GameEvents.onGUIApplicationLauncherReady.Remove(AddButton);
            if (_button != null && ApplicationLauncher.Instance != null) ApplicationLauncher.Instance.RemoveModApplication(_button);
            if (_s != null) _s.Leave();
            if (_panel != null) _panel.Release();
            InputLockManager.RemoveControlLock(PickLock);
            InputLockManager.RemoveControlLock(UndoLock);
            if (_icon != null) Destroy(_icon);
        }

        void Queue(byte[] b) { _inbox.Enqueue(b); }
        void ShipChanged(ShipConstruct s) { _ed.MarkDirty(); }
        void MenuClosed(Part p) { _ed.Touch(p); }
        void ScreenChanged(EditorScreen s) { if (_s != null) _ed.TouchAll(); }     // action groups live inside every part

        void AddButton()
        {
            if (_button != null || ApplicationLauncher.Instance == null) return;
            _icon = Icon();
            var scenes = Game.Named<ApplicationLauncher.AppScenes>("VAB") | Game.Named<ApplicationLauncher.AppScenes>("SPH");
            _button = ApplicationLauncher.Instance.AddModApplication(Toggle, Toggle, null, null, null, null, scenes, _icon);
        }
        void Toggle() { _open = !_open; Prefs.Set("editorOpen", _open ? 1 : 0); if (!_open) _panel.Release(); }

        /// <summary>Two linked rings: two people, one craft.</summary>
        static Texture2D Icon()
        {
            const int n = 38;
            var t = new Texture2D(n, n, TextureFormat.ARGB32, false);
            for (var y = 0; y < n; y++)
                for (var x = 0; x < n; x++)
                {
                    float a = Ring(x, y, 14, 19), b = Ring(x, y, 24, 19);
                    var c = Color.Lerp(Theme.Text, Theme.AccentHot, b > a ? 1 : 0); c.a = Mathf.Max(a, b);
                    t.SetPixel(x, y, c);
                }
            t.Apply();
            return t;
        }
        static float Ring(float x, float y, float cx, float cy) { var d = Mathf.Sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy)); return Mathf.Clamp01(2f - Mathf.Abs(d - 9f)); }

        void Update()
        {
            var now = (double)Time.realtimeSinceStartup;
            while (_inbox.Count > 0)
            {
                var b = _inbox.Dequeue();
                try { _wire.Receive(b, now, (t, r) => On(t, r, now)); }
                catch (Exception e) { Game.Error("reading a co-op message", e); }
            }
            foreach (var old in _offers.Where(o => now - o.Value.Seen > 7).Select(o => o.Key).ToList()) _offers.Remove(old);
            if (_s == null) return;
            if (!Luna.Running) { End("You are no longer connected."); return; }
            try { _ed.Watch(); _s.Tick(now); }
            catch (Exception e) { Game.Error("shared building", e); _s.Leave(); End("Shared building hit a problem and stopped. Your craft is safe."); return; }
            if (_s.State == Session.Phase.Ended) { End(_s.EndReason); return; }
            if (!_sessionLocks) { _sessionLocks = true; InputLockManager.SetControlLock(_undoLock, UndoLock); }
            if ((Input.GetKey(KeyCode.LeftControl) || Input.GetKey(KeyCode.RightControl)) && Input.GetKeyDown(KeyCode.Z) && !EditorLogic.fetch.AnyTextFieldHasFocus()) _s.Undo();
            BlockHeldParts();
            MarkHeldParts();
        }

        void On(Msg t, BinaryReader r, double now)
        {
            if (t == Msg.Announce) { var i = Session.ReadAnnounce(r, now); _offers[i.Id] = i; }
            else if (_s != null) _s.Handle(t, r, now);
        }

        void End(string why)
        {
            _s = null; _sessionLocks = false;
            InputLockManager.RemoveControlLock(UndoLock); InputLockManager.RemoveControlLock(PickLock); _blocking = false;
            Unmark();
            if (!string.IsNullOrEmpty(why)) { Tell(why, Theme.Warn); Game.Say(why); }
        }
        void Tell(string text, Color c) { _note = text; _noteColor = c; }

        // ---- "you can't grab what your friend is holding"

        void BlockHeldParts()
        {
            string who = null;
            if (_s.Locks.Count > 0 && EditorLogic.SelectedPart == null)
            {
                var p = KspEditor.UnderCursor();
                if (p != null) who = _s.BlockedBy(p.craftID);
            }
            if (who != null && Input.GetMouseButtonDown(0)) Game.Say(who + " is working on that part");
            if ((who != null) == _blocking) return;
            _blocking = who != null;
            if (_blocking) InputLockManager.SetControlLock(_pickLocks, PickLock); else InputLockManager.RemoveControlLock(PickLock);
        }

        void MarkHeldParts()
        {
            var ship = EditorLogic.fetch.ship;
            if (ReferenceEquals(_shownLocks, _s.Locks) && _markVersion == _s.Rev && _marked.Keys.All(p => p != null)) return;
            if (_s.Loading || ship == null) return;
            _shownLocks = _s.Locks; _markVersion = _s.Rev;
            Unmark();
            if (_s.Locks.Count == 0) return;
            foreach (var p in ship.parts)
            {
                string who;
                if (p == null || !_s.Locks.TryGetValue(p.craftID, out who) || who == _s.Me) continue;
                p.SetHighlightColor(Theme.Of(who)); p.SetHighlightType(_always); p.SetHighlight(true, false);
                _marked[p] = who;
            }
        }
        void Unmark() { foreach (var p in _marked.Keys) if (p != null) p.SetHighlightDefault(); _marked.Clear(); }

        // ---- window

        void OnGUI()
        {
            if (_ed == null || !enabled) return;
            Theme.Init();
            if (_s != null) Labels();
            if (_open && Luna.Running) _panel.Draw(new Vector2(0.60f, 0.10f), Window);
        }

        void Labels()
        {
            var cam = EditorLogic.fetch == null ? null : EditorLogic.fetch.editorCamera;
            if (cam == null || Event.current.type != EventType.Repaint) return;
            var k = Theme.Scale; var old = GUI.matrix; GUI.matrix = Matrix4x4.Scale(new Vector3(k, k, 1));
            foreach (var g in _marked.Where(m => m.Key != null).GroupBy(m => m.Value))
            {
                var at = cam.WorldToScreenPoint(g.First().Key.transform.position);
                if (at.z <= 0) continue;
                var size = Theme.Tag.CalcSize(new GUIContent(g.Key));
                var r = new Rect(at.x / k - size.x / 2, (Screen.height - at.y) / k - size.y - 14, size.x, size.y);
                var c = GUI.contentColor; GUI.contentColor = Theme.Of(g.Key); GUI.Label(r, g.Key, Theme.Tag); GUI.contentColor = c;
            }
            GUI.matrix = old;
        }

        void Window(int id)
        {
            GUILayout.BeginHorizontal();
            GUILayout.Label("Build together", Theme.Title);
            GUILayout.FlexibleSpace();
            if (GUILayout.Button("Hide", Theme.Quiet, GUILayout.ExpandWidth(false))) Toggle();
            GUILayout.EndHorizontal();
            GUILayout.Space(8);
            if (_s == null) Lobby(); else Live();
            if (_note != "") { GUILayout.Space(10); Theme.Label(_note, Theme.Small, _noteColor); }
            GUI.DragWindow();
        }

        void Lobby()
        {
            GUILayout.Label("This hangar is private. Share your craft, or join a friend's.", Theme.Small);
            GUILayout.Space(10);
            var ship = EditorLogic.fetch == null ? null : EditorLogic.fetch.ship;
            var has = ship != null && ship.parts != null && ship.parts.Count > 0;
            if (Theme.Btn("Share my craft", Theme.Primary, has && _ed.Idle)) Share();
            if (!has) { GUILayout.Space(6); GUILayout.Label("Place a first part to share.", Theme.Small); }
            foreach (var o in _offers.Values.OrderBy(o => o.Host).ToList())
            {
                GUILayout.Space(10);
                GUILayout.BeginVertical(Theme.CardBox);
                Theme.Label(o.Host, Theme.Body, Theme.Of(o.Host));
                GUILayout.Label(o.CraftName + "  |  " + o.PartCount + (o.PartCount == 1 ? " part" : " parts") + "  |  " + o.Facility, Theme.Small);
                GUILayout.Space(8);
                if (o.Pack != Game.Pack) Theme.Label("Different mod pack version. Both run the installer again.", Theme.Small, Theme.Bad);
                else if (o.Facility != _ed.Facility) Theme.Label("Go to the " + o.Facility + " to join.", Theme.Small, Theme.Warn);
                else if (Theme.Btn("Join", Theme.Button, _ed.Idle)) Join(o);
                GUILayout.EndVertical();
            }
        }

        void Live()
        {
            if (_s.State == Session.Phase.Joining) GUILayout.Label("Joining " + _s.HostName + "...", Theme.Body);
            else
            {
                foreach (var m in _s.Members)
                {
                    var n = _s.Locks.Count(l => l.Value == m);
                    GUILayout.BeginHorizontal();
                    Theme.Label(m == _s.Me ? m + " (you)" : m, Theme.Body, Theme.Of(m));
                    GUILayout.FlexibleSpace();
                    GUILayout.Label(n == 0 ? "looking" : n == 1 ? "has 1 part" : "has " + n + " parts", Theme.Small);
                    GUILayout.EndHorizontal();
                }
                GUILayout.Space(8);
                GUILayout.Label(_s.Settled ? "Up to date" : _s.WaitingEdits > 0 && !_ed.Idle ? "New changes will appear when you let go" : "Syncing...", Theme.Small);
            }
            if (_s.IsHost && _s.Members.Count == 1 && _offers.Count > 0) { GUILayout.Space(8); Theme.Label(_offers.Values.First().Host + " is sharing too. Stop sharing to join them.", Theme.Small, Theme.Warn); }
            GUILayout.Space(10);
            GUILayout.BeginHorizontal();
            if (Theme.Btn("Undo mine", Theme.Button, _s.CanUndo)) _s.Undo();
            GUILayout.Space(8);
            if (GUILayout.Button(_s.IsHost ? "Stop sharing" : "Leave", Theme.Button)) { _s.Leave(); End(""); Tell("You kept a copy of the craft.", Theme.Dim); }
            GUILayout.EndHorizontal();
        }

        int Seed { get { return Guid.NewGuid().GetHashCode(); } }
        void Share()
        {
            Tell("", Theme.Dim);
            try { _s = Session.Share(Luna.PlayerName, Game.Pack, _ed, _wire, Time.realtimeSinceStartup, Seed); if (_s == null) Tell("Place a first part to share.", Theme.Warn); }
            catch (Exception e) { Game.Error("sharing", e); _s = null; Tell("This craft could not be shared: " + e.Message, Theme.Bad); }
        }
        void Join(SessionInfo o) { Tell("", Theme.Dim); _s = Session.Join(o, Luna.PlayerName, Game.Pack, _ed, _wire, Time.realtimeSinceStartup, Seed); }
    }
}
