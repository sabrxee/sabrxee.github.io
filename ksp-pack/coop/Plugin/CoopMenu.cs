using System;
using System.IO;
using System.Linq;
using OrbitalCoop.Core;
using UnityEngine;

namespace OrbitalCoop
{
    /// <summary>The server outlives scene changes, so it lives here rather than in a menu object.</summary>
    static class Hosting
    {
        static ServerHost _h;
        public static ServerHost Server
        {
            get
            {
                if (_h == null)
                {
                    var dir = Path.Combine(Game.Root, "OrbitalCoop");
                    _h = new ServerHost(Path.Combine(dir, "Server/Server.exe"), Path.Combine(dir, "World"));
                    Application.quitting += () => _h.Stop();
                }
                return _h;
            }
        }
    }

    /// <summary>Main menu: host or join, nothing else to learn.</summary>
    [KSPAddon(KSPAddon.Startup.MainMenu, false)]
    public sealed class CoopMenu : MonoBehaviour
    {
        enum Page { Choose, Host, Join }
        static readonly string[] Modes = { "Sandbox", "Science", "Career" };
        static string _lastFailure = "";
        Page _page; Panel _panel; string _name, _code, _problem = ""; int _mode; bool _list, _connecting, _askNew, _hidLuna; float _copied, _connectStart; string _pass;

        void Start()
        {
            Luna.Hook();
            _name = Clean(Prefs.Get("name", Luna.Loaded ? Luna.PlayerName : ""));
            if (_name == "" || _name == "Player") _name = Clean(Environment.UserName);
            _code = Prefs.Get("lastInvite", ""); _mode = Mathf.Clamp(Prefs.Get("mode", 0), 0, 2); _list = Prefs.Get("list", 0) == 1;
            _pass = Prefs.Get("password", ""); if (_pass == "") Prefs.Set("password", _pass = Invite.NewPassword());
            _panel = new Panel(76020, "menu", 400, Game.Locks("MAIN_MENU", "UI_MAIN"));
            if (Hosting.Server.State == ServerHost.Phase.Running) _page = Page.Host;
        }
        void OnDestroy() { if (_panel != null) _panel.Release(); }

        /// <summary>Luna allows A-Z, digits, - and _, at most 15 characters.</summary>
        static string Clean(string s) { return new string((s ?? "").Where(c => c < 128 && (char.IsLetterOrDigit(c) || c == '-' || c == '_')).Take(15).ToArray()); }

        void Update()
        {
            var h = Hosting.Server;
            h.Poll();
            if (Luna.Loaded && !_hidLuna) { Luna.ShowWindows = false; _hidLuna = true; }     // one multiplayer window at a time; Luna's stays on its toolbar button
            if (_connecting)
            {
                if (!Luna.Offline) _lastFailure = Luna.Status;
                else if (Time.realtimeSinceStartup - _connectStart > 1.5f) { _connecting = false; _problem = Explain(Luna.Status == "" ? _lastFailure : Luna.Status); }
            }
        }

        static string Explain(string s)
        {
            var l = s.ToLowerInvariant();
            if (l.Contains("password")) return "Wrong password. Ask for a fresh invite and paste all of it.";
            if (l.Contains("version")) return "Your multiplayer versions differ. Both run the installer again.";
            if (l.Contains("timeout") || l.Contains("timed out") || l.Contains("connecting to")) return "No answer. Check that your friend's game says it is ready, and that the invite is copied in full.";
            if (l.Contains("hostname")) return "That address does not exist. Paste the invite again.";
            return s == "" ? "The connection failed." : s;
        }

        void OnGUI()
        {
            if (_panel == null) return;
            _panel.Draw(new Vector2(0.72f, 0.28f), Window);
        }

        void Window(int id)
        {
            GUILayout.BeginHorizontal();
            GUILayout.Label(_page == Page.Host ? "Host a game" : _page == Page.Join ? "Join a game" : "Play together", Theme.Title);
            GUILayout.FlexibleSpace();
            var h = Hosting.Server; var hosting = h.State == ServerHost.Phase.Starting || h.State == ServerHost.Phase.Running;
            if (_page != Page.Choose && !_connecting && !hosting && GUILayout.Button("Back", Theme.Quiet, GUILayout.ExpandWidth(false))) { _page = Page.Choose; _problem = ""; _askNew = false; }
            GUILayout.EndHorizontal();
            GUILayout.Space(10);
            if (!Luna.Loaded) Theme.Label("Luna Multiplayer did not load. Run the installer again and choose Repair.", Theme.Body, Theme.Bad);
            else if (!Luna.Ready) GUILayout.Label("Read and accept Luna Multiplayer's notice first, then restart the game if this message stays.", Theme.Body);
            else if (_page == Page.Choose) Choose();
            else if (_page == Page.Host) Host(h, hosting);
            else Join();
            if (_problem != "") { GUILayout.Space(10); Theme.Label(_problem, Theme.Body, Theme.Bad); }
            GUI.DragWindow();
        }

        void NameField()
        {
            GUILayout.Label("Your name", Theme.Small); GUILayout.Space(4);
            _name = Clean(GUILayout.TextField(_name, 15, Theme.Field)); GUILayout.Space(12);
        }

        void Choose()
        {
            NameField();
            var ok = _name.Length > 0;
            if (Theme.Btn("Host a game", Theme.Primary, ok)) { _page = Page.Host; _problem = ""; }
            GUILayout.Space(8);
            if (Theme.Btn("Join a friend", Theme.Button, ok)) { _page = Page.Join; _problem = ""; }
            GUILayout.Space(14);
            var guard = Prefs.Get("fpsGuard", 1) == 1;
            GUILayout.BeginHorizontal();
            GUILayout.BeginVertical();
            GUILayout.Label("Frame rate guard", Theme.Body);
            GUILayout.Label("Eases shadows and detail when the game slows down.", Theme.Small);
            GUILayout.EndVertical();
            GUILayout.Space(10);
            if (GUILayout.Button(guard ? "On" : "Off", Theme.Button, GUILayout.Width(64))) Prefs.Set("fpsGuard", guard ? 0 : 1);
            GUILayout.EndHorizontal();
        }

        void Host(ServerHost h, bool hosting)
        {
            if (!hosting)
            {
                if (h.State == ServerHost.Phase.Failed) { Theme.Label(h.Error, Theme.Body, Theme.Bad); GUILayout.Space(10); }
                if (h.WorldExists)
                {
                    GUILayout.Label("Continues your saved world.", Theme.Body); GUILayout.Space(10);
                    if (_askNew)
                    {
                        GUILayout.Label("Start fresh? The old world is kept in the OrbitalCoop folder.", Theme.Small); GUILayout.Space(6);
                        GUILayout.BeginHorizontal();
                        if (GUILayout.Button("Start fresh", Theme.Button)) { try { h.ArchiveWorld(); } catch (Exception e) { _problem = "Could not set the old world aside: " + e.Message; } _askNew = false; }
                        GUILayout.Space(8);
                        if (GUILayout.Button("Keep it", Theme.Button)) _askNew = false;
                        GUILayout.EndHorizontal(); GUILayout.Space(10);
                    }
                    else { if (GUILayout.Button("Start a new world instead", Theme.Quiet, GUILayout.ExpandWidth(false))) _askNew = true; GUILayout.Space(8); }
                }
                else
                {
                    GUILayout.Label("Game type", Theme.Small); GUILayout.Space(4);
                    GUILayout.BeginHorizontal();
                    for (var i = 0; i < Modes.Length; i++) { if (i > 0) GUILayout.Space(6); if (GUILayout.Button(Modes[i], i == _mode ? Theme.Primary : Theme.Button)) { _mode = i; Prefs.Set("mode", i); } }
                    GUILayout.EndHorizontal(); GUILayout.Space(12);
                }
                if (Theme.Btn("Start hosting", Theme.Primary, true)) { _problem = ""; SaveName(); h.Start(_name, _pass, Modes[_mode], _list); }
                return;
            }
            if (h.State == ServerHost.Phase.Starting) { GUILayout.Label("Starting your server. This takes a few seconds.", Theme.Body); return; }

            bool good; var advice = h.Advice(out good);
            var outside = new Invite { Host = h.PublicIp, Port = h.Port, Password = h.Password }; var inside = outside; inside.Host = h.LanIp;
            if (h.PublicIp != "") InviteCard("Invite for a friend online", outside.ToString());
            GUILayout.Space(8);
            InviteCard("Same house or Wi-Fi", inside.ToString());
            GUILayout.Space(8);
            Theme.Label(advice, Theme.Small, good ? Theme.Good : h.Upnp == "checking" || h.Upnp == "" ? Theme.Dim : Theme.Warn);
            GUILayout.Space(12);
            if (_connecting) { GUILayout.Label(Luna.Status, Theme.Body); return; }
            if (Theme.Btn("Enter my game", Theme.Primary, true)) Connect("127.0.0.1", h.Port, h.Password);
            GUILayout.Space(8);
            if (GUILayout.Button("Stop hosting", Theme.Button)) h.Stop();
        }

        void InviteCard(string label, string code)
        {
            GUILayout.BeginVertical(Theme.CardBox);
            GUILayout.Label(label, Theme.Small); GUILayout.Space(6);
            GUILayout.Label(code, Theme.Code); GUILayout.Space(8);
            var fresh = Time.realtimeSinceStartup - _copied < 2f && GUIUtility.systemCopyBuffer == code;
            if (GUILayout.Button(fresh ? "Copied" : "Copy invite", Theme.Button)) { GUIUtility.systemCopyBuffer = code; _copied = Time.realtimeSinceStartup; }
            GUILayout.EndVertical();
        }

        void Join()
        {
            GUILayout.Label("Invite from your friend", Theme.Small); GUILayout.Space(4);
            GUILayout.BeginHorizontal();
            _code = GUILayout.TextField(_code, 200, Theme.Field);
            GUILayout.Space(6);
            if (GUILayout.Button("Paste", Theme.Button, GUILayout.Width(80))) _code = (GUIUtility.systemCopyBuffer ?? "").Trim();
            GUILayout.EndHorizontal();
            GUILayout.Space(12);
            Invite inv; var ok = Invite.TryParse(_code, out inv);
            if (_connecting)
            {
                GUILayout.Label(Luna.Status, Theme.Body); GUILayout.Space(8);
                if (GUILayout.Button("Cancel", Theme.Button)) { _connecting = false; Luna.Disconnect(); }
                return;
            }
            if (_code != "" && !ok) { Theme.Label("An invite looks like 203.0.113.5:8800#K7PQ2M", Theme.Small, Theme.Warn); GUILayout.Space(8); }
            if (Theme.Btn("Connect", Theme.Primary, ok)) { Prefs.Set("lastInvite", _code); SaveName(); Connect(inv.Host, inv.Port, inv.Password); }
        }

        void SaveName() { Prefs.Set("name", _name); Luna.PlayerName = _name; }

        void Connect(string host, int port, string password)
        {
            _problem = ""; _lastFailure = ""; _connecting = true; _connectStart = Time.realtimeSinceStartup;
            try { Luna.Connect(host, port, password); }
            catch (Exception e) { _connecting = false; _problem = "The connection failed: " + e.Message; Game.Error("connecting", e); }
        }
    }
}
