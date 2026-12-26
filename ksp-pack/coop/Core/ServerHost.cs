using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Xml;

namespace OrbitalCoop.Core
{
    /// <summary>What you send a friend: "203.0.113.5:8800#K7PQ2M".</summary>
    public struct Invite
    {
        public string Host; public int Port; public string Password;
        public override string ToString() { return Host + ":" + Port + (string.IsNullOrEmpty(Password) ? "" : "#" + Password); }

        public static bool TryParse(string text, out Invite inv)
        {
            inv = new Invite { Port = 8800, Password = "" };
            text = (text ?? "").Trim().Trim('"', '`', '<', '>').Trim();
            if (text.Length == 0 || text.Length > 200) return false;
            var hash = text.IndexOf('#');
            if (hash >= 0) { inv.Password = text.Substring(hash + 1).Trim(); text = text.Substring(0, hash).Trim(); }
            var colon = text.LastIndexOf(':');
            var v6 = text.IndexOf(':') != colon && !text.StartsWith("[");      // a bare IPv6 address has no port
            if (colon >= 0 && !v6 && !text.EndsWith("]"))
            {
                int p;
                if (!int.TryParse(text.Substring(colon + 1), out p) || p < 1 || p > 65535) return false;
                inv.Port = p;
                text = text.Substring(0, colon).Trim();
            }
            inv.Host = text.Trim('[', ']');
            return Uri.CheckHostName(inv.Host) != UriHostNameType.Unknown;
        }

        public static string NewPassword()
        {
            const string letters = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";           // nothing that is misread aloud
            var b = new byte[6];
            using (var r = System.Security.Cryptography.RandomNumberGenerator.Create()) r.GetBytes(b);
            return new string(b.Select(x => letters[x % letters.Length]).ToArray());
        }
    }

    /// <summary>Runs the bundled multiplayer server as a hidden child of the game.</summary>
    public sealed class ServerHost
    {
        public enum Phase { Stopped, Starting, Running, Failed }
        public Phase State { get; private set; }
        public string Error { get; private set; }
        public int Port { get; private set; }
        public string Password { get; private set; }
        public string LanIp { get; private set; }
        public string PublicIp { get; private set; }
        public string Upnp { get; private set; }
        public string RouterIp { get; private set; }

        readonly string _serverExe, _world;
        Process _proc, _closing; Action _queued;
        DateTime _started, _lastPoll;
        string StatusFile { get { return Path.Combine(_world, "coop-status.txt"); } }
        string StopFile { get { return Path.Combine(_world, "coop-stop.txt"); } }

        public ServerHost(string serverExe, string worldFolder) { _serverExe = serverExe; _world = worldFolder; Error = Password = LanIp = PublicIp = Upnp = RouterIp = ""; }

        public bool WorldExists { get { return Directory.Exists(Path.Combine(_world, "Universe", "Vessels")); } }

        /// <summary>Sets the current world aside (never deletes it) so the next start is fresh.</summary>
        public void ArchiveWorld()
        {
            if (State == Phase.Running || State == Phase.Starting) throw new InvalidOperationException("Stop hosting first");
            if (_closing != null) _closing.WaitForExit(10000);      // let it finish saving
            if (Directory.Exists(_world)) Directory.Move(_world, _world + " " + DateTime.Now.ToString("yyyy-MM-dd HHmmss"));
        }

        public void Start(string hostName, string password, string gameMode, bool listPublicly)
        {
            if (State == Phase.Starting || State == Phase.Running) return;
            Error = ""; PublicIp = Upnp = RouterIp = "";
            // Two servers must never share one world: wait until the last one has saved and gone.
            if (_closing != null && !_closing.HasExited) { State = Phase.Starting; _started = DateTime.UtcNow; _queued = () => { State = Phase.Stopped; Start(hostName, password, gameMode, listPublicly); }; return; }
            try
            {
                if (!File.Exists(_serverExe)) throw new FileNotFoundException("The server is missing. Run the installer again.");
                var fresh = !WorldExists;
                Directory.CreateDirectory(Path.Combine(_world, "Config"));
                File.Delete(StatusFile); File.Delete(StopFile);
                AddPlugins();
                Port = FreePort(8800); Password = password; LanIp = FindLanIp();
                var general = new Dictionary<string, string>
                {
                    { "ServerName", hostName + "'s game" }, { "Description", "Orbital Coop" }, { "Password", password }, { "ServerMotd", "Welcome, %Name%!" },
                    { "MaxPlayers", "8" }, { "ModControl", "false" }, { "MaxVesselParts", "5000" }, { "TerrainQuality", "High" },
                };
                if (fresh) general["GameMode"] = gameMode;
                Settings("GeneralSettings", general);
                Settings("ConnectionSettings", new Dictionary<string, string> { { "Port", Port.ToString() }, { "Upnp", "true" } });
                Settings("WebsiteSettings", new Dictionary<string, string> { { "EnableWebsite", "false" } });
                Settings("MasterServerSettings", new Dictionary<string, string> { { "RegisterWithMasterServer", listPublicly ? "true" : "false" } });

                var info = new ProcessStartInfo(_serverExe,
                    "-d " + Quote(_world) + " --coop-status " + Quote(StatusFile) + " --coop-stop " + Quote(StopFile) + " --coop-parent " + Process.GetCurrentProcess().Id)
                { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(_serverExe) };
                _proc = Process.Start(info);
                _started = DateTime.UtcNow;
                State = Phase.Starting;
            }
            catch (Exception e) { State = Phase.Failed; Error = e.Message; }
        }

        /// <summary>Call often; looks at the server at most twice a second.</summary>
        public void Poll()
        {
            if ((State != Phase.Starting && State != Phase.Running) || (DateTime.UtcNow - _lastPoll).TotalSeconds < 0.5) return;
            _lastPoll = DateTime.UtcNow;
            if (_queued != null) { if (_closing.HasExited) { var go = _queued; _queued = null; go(); } return; }
            var s = ReadStatus();
            string v;
            if (s.TryGetValue("state", out v) && v == "failed") { Fail(s["error"]); return; }
            if (_proc.HasExited) { Fail("The server closed unexpectedly. Its log is in " + Path.Combine(_world, "logs")); return; }
            if (v == "running")
            {
                State = Phase.Running;
                Upnp = s["upnp"]; RouterIp = s["router_ip"]; PublicIp = s["public_ip"] != "" ? s["public_ip"] : s["router_ip"];
            }
            else if ((DateTime.UtcNow - _started).TotalSeconds > 90) { Fail("The server took too long to start"); Kill(); }
        }

        /// <summary>The server looks for its add-ons inside the world folder. A missing one only costs a convenience, so it never stops hosting.</summary>
        void AddPlugins()
        {
            try
            {
                var from = Path.Combine(Path.GetDirectoryName(_serverExe), "Plugins"); if (!Directory.Exists(from)) return;
                var to = Path.Combine(_world, "Plugins"); Directory.CreateDirectory(to);
                foreach (var f in Directory.GetFiles(from, "*.dll")) File.Copy(f, Path.Combine(to, Path.GetFileName(f)), true);
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { }
        }

        void Fail(string why) { State = Phase.Failed; Error = why; }

        /// <summary>Asks the server to save and close. Returns at once; the server also closes by itself when the game does.</summary>
        public void Stop()
        {
            _queued = null;
            if (_proc == null || State == Phase.Stopped) { State = Phase.Stopped; return; }
            State = Phase.Stopped;
            var p = _proc; _proc = null; _closing = p;
            try { File.WriteAllText(StopFile, "stop"); } catch (IOException) { }
            ThreadPool.QueueUserWorkItem(_ => { try { if (!p.WaitForExit(15000)) p.Kill(); } catch (Exception) { /* already gone */ } });
        }

        void Kill() { try { if (_proc != null && !_proc.HasExited) _proc.Kill(); } catch (Exception) { /* already gone */ } }

        /// <summary>Can someone outside this home reach us? Plain words for the host.</summary>
        public string Advice(out bool good)
        {
            good = false;
            if (Upnp == "" || Upnp == "checking") return "Checking your internet connection...";
            if (PublicIp == "") return "Could not find your internet address. Friends on your own network can still join.";
            if (Upnp != "yes") return "Your router did not open the port by itself. Forward UDP port " + Port + " to " + LanIp + " in the router, or both install Tailscale and use its address.";
            if (RouterIp != "" && (IsPrivate(RouterIp) || RouterIp != PublicIp)) return "Your internet provider blocks direct hosting. Let your friend host, or both install Tailscale and use its address.";
            good = true;
            return "Your router is open. Send the invite to your friend.";
        }

        public static bool IsPrivate(string ip)
        {
            IPAddress a;
            if (!IPAddress.TryParse(ip, out a) || a.AddressFamily != AddressFamily.InterNetwork) return false;
            var b = a.GetAddressBytes();
            return b[0] == 10 || b[0] == 127 || (b[0] == 172 && b[1] >= 16 && b[1] < 32) || (b[0] == 192 && b[1] == 168) || (b[0] == 100 && b[1] >= 64 && b[1] < 128) || (b[0] == 169 && b[1] == 254);
        }

        Dictionary<string, string> ReadStatus()
        {
            var d = new Dictionary<string, string>();
            foreach (var k in new[] { "error", "upnp", "router_ip", "public_ip" }) d[k] = "";
            try
            {
                foreach (var l in File.ReadAllLines(StatusFile)) { var e = l.IndexOf('='); if (e > 0) d[l.Substring(0, e)] = l.Substring(e + 1); }
            }
            catch (IOException) { /* not written yet */ }
            catch (UnauthorizedAccessException) { /* being replaced right now */ }
            return d;
        }

        /// <summary>Changes only the listed values and leaves anything else the host tuned by hand.</summary>
        void Settings(string name, Dictionary<string, string> values)
        {
            var path = Path.Combine(Path.Combine(_world, "Config"), name + ".xml");
            var x = new XmlDocument();
            try { x.Load(path); }
            catch (Exception e) when (e is IOException || e is XmlException) { x = new XmlDocument(); x.AppendChild(x.CreateXmlDeclaration("1.0", "utf-8", null)); x.AppendChild(x.CreateElement(name + "Definition")); }
            foreach (var kv in values)
            {
                var n = x.DocumentElement.SelectSingleNode(kv.Key) ?? x.DocumentElement.AppendChild(x.CreateElement(kv.Key));
                n.InnerText = kv.Value;
            }
            using (var w = new StreamWriter(path, false, new UTF8Encoding(false))) x.Save(w);
        }

        static string Quote(string s) { return "\"" + s.TrimEnd('\\') + "\""; }

        static int FreePort(int first)
        {
            for (var p = first; p < first + 20; p++)
                try { using (var s = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp)) { s.ExclusiveAddressUse = true; s.Bind(new IPEndPoint(IPAddress.Any, p)); return p; } }
                catch (SocketException) { }
            return first;
        }

        /// <summary>The address other computers in the house use. Asks the system which way is out; sends nothing.</summary>
        static string FindLanIp()
        {
            try { using (var s = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp)) { s.Connect("203.0.113.1", 9); return ((IPEndPoint)s.LocalEndPoint).Address.ToString(); } }
            catch (SocketException) { return "127.0.0.1"; }
        }
    }
}
