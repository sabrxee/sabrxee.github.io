using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using OrbitalInstaller.Engine;

/// <summary>usage: Tests.exe quick [work folder]  |  Tests.exe full (work folder) (lock.json) (folder of sha256.zip) (server.zip) (plugin.dll)</summary>
static class Program
{
    static string _work; static int _failed;
    static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }
    static void Test(string name, Action a) { try { a(); Console.WriteLine("pass  " + name); } catch (Exception e) { _failed++; Console.WriteLine("FAIL  " + name + ": " + e); } }
    static void Put(string root, string rel, string text) { var p = Path.Combine(root, rel); Directory.CreateDirectory(Path.GetDirectoryName(p)); File.WriteAllText(p, text); }
    static string Get(string root, string rel) { var p = Path.Combine(root, rel); return File.Exists(p) ? File.ReadAllText(p) : null; }
    static string Hash(byte[] b) { using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(b)).Replace("-", ""); }
    static byte[] Zip(params string[] files) { var m = new MemoryStream(); using (var z = new ZipArchive(m, ZipArchiveMode.Create, true)) for (var i = 0; i < files.Length; i += 2) using (var w = new StreamWriter(z.CreateEntry(files[i]).Open())) w.Write(files[i + 1]); return m.ToArray(); }

    static string NewGame(string name)
    {
        var g = Path.Combine(_work, name); if (Directory.Exists(g)) Directory.Delete(g, true);
        Put(g, "KSP_x64.exe", "x"); Put(g, "buildID64.txt", "build id = 03190\nx"); Put(g, "GameData/Squad/squad.cfg", "stock"); Put(g, "GameData/SquadExpansion/Serenity/a.cfg", "dlc");
        Put(g, "GameData/OldMod/old.cfg", "old"); Put(g, "GameData/Alpha/mine.cfg", "older alpha"); Put(g, "GameData/ModuleManager.4.0.dll", "mm"); Put(g, "GameData/ModuleManager.ConfigCache", "c");
        Put(g, "saves/My career/persistent.sfs", "career"); Put(g, "saves/training/t.sfs", "t"); Put(g, "Ships/VAB/Stock.craft", "stock"); Put(g, "Ships/VAB/Demo.craft", "the player's own Demo"); Put(g, "PartDatabase.cfg", "pdb");
        Put(g, "settings.cfg", "// KSP Game Settings\nTEXTURE_QUALITY = 0\nMY_KEY = 5\nTERRAIN\n{\n\tpreset = Low\n\tPRESET\n\t{\n\t\tname = Low\n\t}\n}\n");
        return g;
    }
    static string Snapshot(string g) { return string.Join("\n", Directory.GetFiles(g, "*", SearchOption.AllDirectories).Where(f => !f.Substring(g.Length).StartsWith(Path.DirectorySeparatorChar + "OrbitalCoop")).OrderBy(f => f, StringComparer.Ordinal).Select(f => f.Substring(g.Length) + "=" + File.ReadAllText(f))); }

    /// <summary>A web server that drops connections halfway, ignores or honours ranges, and can send junk.</summary>
    sealed class BadWeb : IDisposable
    {
        readonly TcpListener _l = new TcpListener(IPAddress.Loopback, 0); public readonly Dictionary<string, byte[]> Files = new Dictionary<string, byte[]>(); public readonly HashSet<string> Junk = new HashSet<string>(); public int Cuts, Hits, Resumes; public bool Down; readonly Random _r = new Random(1);
        public string Url { get { return "http://127.0.0.1:" + ((IPEndPoint)_l.LocalEndpoint).Port + "/"; } }
        public BadWeb() { _l.Start(); new Thread(Loop) { IsBackground = true }.Start(); }
        void Loop() { while (true) { TcpClient c; try { c = _l.AcceptTcpClient(); } catch (Exception) { return; } ThreadPool.QueueUserWorkItem(_ => { try { Serve(c); } catch (Exception) { } finally { c.Close(); } }); } }
        void Serve(TcpClient c)
        {
            var s = c.GetStream(); var r = new StreamReader(s); var name = r.ReadLine().Split(' ')[1].TrimStart('/'); long from = 0; string l; while (!string.IsNullOrEmpty(l = r.ReadLine())) if (l.StartsWith("Range: bytes=")) from = long.Parse(l.Substring(13).TrimEnd('-'));
            Interlocked.Increment(ref Hits); byte[] f; bool cut; lock (_r) cut = _r.Next(2) == 0;
            if (Down || !Files.TryGetValue(name, out f)) { var n = Encoding.ASCII.GetBytes("HTTP/1.1 503 No\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); s.Write(n, 0, n.Length); return; }
            if (Junk.Contains(name)) f = new byte[f.Length]; if (from > 0) Interlocked.Increment(ref Resumes);
            var h = Encoding.ASCII.GetBytes((from > 0 ? "HTTP/1.1 206 P\r\nContent-Range: bytes " + from + "-" + (f.Length - 1) + "/" + f.Length : "HTTP/1.1 200 OK") + "\r\nContent-Length: " + (f.Length - from) + "\r\nConnection: close\r\n\r\n"); s.Write(h, 0, h.Length);
            var len = (int)(f.Length - from); if (cut) { len /= 2; Interlocked.Increment(ref Cuts); } s.Write(f, (int)from, len); s.Flush();
        }
        public void Dispose() { _l.Stop(); }
    }

    static readonly byte[] Server = Zip("Server.exe", "srv", "lib/a.dll", "a");
    static Pack MakePack(BadWeb w, string version)
    {
        var rnd = new Random(5); var big = new byte[600000]; rnd.NextBytes(big);
        w.Files["alpha.zip"] = Zip("Alpha-" + version + "/GameData/Alpha/a.cfg", "alpha " + version, "Alpha-" + version + "/GameData/Alpha/Sub/b.txt", Convert.ToBase64String(big), "Alpha-" + version + "/Craft Files/Demo.craft", "pack demo", "Extras/not/for/this/game/version/Alpha/deeper.cfg", "no");
        w.Files["beta.zip"] = Zip("GameData/Beta/Plugins/Beta.dll", "dll" + version, "GameData/Beta/b.cfg", "b", "GameData/Beta/Thumbs.db", "junk", "GameData/Beta/skip/x.cfg", "no", "ModuleManager.4.2.dll", "mm");
        Func<string, string, string, string> mod = (id, zip, rules) => "{\"identifier\":\"" + id + "\",\"name\":\"" + id + "\",\"version\":\"1\",\"download\":[\"" + w.Url + "missing-" + zip + "\",\"" + w.Url + zip + "\"],\"download_size\":" + w.Files[zip].Length + ",\"download_hash\":{\"sha256\":\"" + Hash(w.Files[zip]) + "\"},\"license\":\"MIT\",\"install_size\":1000" + (rules == null ? "" : ",\"install\":" + rules) + "}";
        return Pack.Load("{\"mods\":[" + mod("Alpha", "alpha.zip", "[{\"find\":\"Alpha\",\"install_to\":\"GameData\"},{\"find\":\"Craft Files\",\"install_to\":\"Ships\",\"as\":\"VAB\"}]") + "," + mod("Beta", "beta.zip", "[{\"find\":\"Beta\",\"install_to\":\"GameData\",\"filter\":[\"skip\",\"Beta.dll\"]}]") + ","
            + mod("Beta-Core", "beta.zip", "[{\"file\":\"GameData/Beta/Plugins/Beta.dll\",\"install_to\":\"GameData/Beta/Plugins\"}]") + "," + mod("MM", "beta.zip", "[{\"find_regexp\":\"ModuleManager.*\\\\.dll$\",\"find_matches_files\":true,\"install_to\":\"GameData\"}]") + "]}", version);
    }
    static Installer Make(string g, Pack p, CancellationToken c = default(CancellationToken)) { return new Installer(g, p, Encoding.ASCII.GetBytes("plugin"), () => new MemoryStream(Server), c); }
    static void Installed(string g, string v)
    {
        Check(Get(g, "GameData/Alpha/a.cfg") == "alpha " + v, "alpha"); Check(Get(g, "GameData/Alpha/mine.cfg") == null && !Directory.Exists(Path.Combine(g, "GameData/OldMod")), "old mods still there"); Check(Get(g, "GameData/Beta/Plugins/Beta.dll") == "dll" + v, "beta dll"); Check(!Directory.Exists(Path.Combine(g, "GameData/Beta/skip")) && Get(g, "GameData/Beta/Thumbs.db") == null, "filter");
        Check(Get(g, "GameData/ModuleManager.4.2.dll") == "mm" && Get(g, "GameData/ModuleManager.4.0.dll") == null, "mm"); Check(Get(g, "GameData/Squad/squad.cfg") == "stock" && Get(g, "GameData/SquadExpansion/Serenity/a.cfg") == "dlc", "stock"); Check(Get(g, "Ships/VAB/Demo.craft") == "pack demo" && Get(g, "Ships/VAB/Stock.craft") == "stock", "ships");
        Check(Get(g, "OrbitalCoop/Server/lib/a.dll") == "a" && Get(g, "GameData/OrbitalCoop/Plugins/OrbitalCoop.dll") == "plugin", "own files"); Check(Get(g, "saves/My career/persistent.sfs") == null && Get(g, "saves/training/t.sfs") == "t", "saves"); Check(!Directory.Exists(Path.Combine(g, "OrbitalCoop/Staging")) && !Directory.Exists(Path.Combine(g, "OrbitalCoop/Downloads")), "leftovers");
    }

    static void Quick()
    {
        var web = new BadWeb(); Downloader.WaitMs = 10;
        Test("install over old mods with a bad connection, then restore exactly", () =>
        {
            var g = NewGame("g 1"); var before = Snapshot(g); var p = MakePack(web, "1"); Check(Game.Problem(g) == null, Game.Problem(g) ?? "");
            var i = Make(g, p); i.Install(); Installed(g, "1"); Check(i.InstalledId == p.Id && i.HasBackup && Get(g, "GameData/OrbitalCoop/pack.txt") == p.Id, "state"); Check(web.Cuts > 0 && web.Resumes > 0, "the bad connection was not exercised");
            Check(i.Verify().Count == 0, "verify: " + string.Join(",", i.Verify()));
            Put(g, "saves/Moon trip/persistent.sfs", "pack save"); Graphics.Apply(g, 0); Check(Get(g, "settings.cfg").Contains("TEXTURE_QUALITY = 1") && Get(g, "settings.cfg").Contains("MY_KEY = 5") && Get(g, "settings.cfg").Contains("\tpreset = High") && Get(g, "settings.cfg").Contains("name = Low"), "settings:\n" + Get(g, "settings.cfg"));
            i.Restore(); Check(Snapshot(g).Replace("\r", "") == before.Replace("\r", ""), "not the same:\n" + Snapshot(g)); Check(!i.HasBackup && i.InstalledId == null, "state after restore");
            i.Install(); Installed(g, "1"); Check(Get(g, "saves/Moon trip/persistent.sfs") == "pack save", "pack save did not come back");
        });
        Test("update keeps settings, saves, the first backup and added mods", () =>
        {
            var g = NewGame("g2"); var before = Snapshot(g); Make(g, MakePack(web, "1")).Install();
            Put(g, "GameData/LunaMultiplayer/Data/settings.xml", "mine"); Put(g, "GameData/OrbitalCoop/PluginData/prefs.cfg", "prefs"); Put(g, "saves/S/persistent.sfs", "s"); Put(g, "GameData/FriendMod/x.cfg", "x");
            var p2 = MakePack(web, "2"); Make(g, p2).Install(); Installed(g, "2"); Check(Get(g, "GameData/LunaMultiplayer/Data/settings.xml") == "mine" && Get(g, "GameData/OrbitalCoop/PluginData/prefs.cfg") == "prefs" && Get(g, "saves/S/persistent.sfs") == "s", "carry");
            Check(Directory.GetDirectories(Path.Combine(g, "OrbitalCoop"), "Previous pack*").Length == 1, "added mod thrown away"); Make(g, p2).Restore(); Check(Snapshot(g) == before, "restore after update:\n" + Snapshot(g));
        });
        Test("repair fixes only what is broken", () =>
        {
            var g = NewGame("g3"); var p = MakePack(web, "1"); Make(g, p).Install(); Put(g, "GameData/Alpha/Sub/b.txt", "broken"); File.Delete(Path.Combine(g, "GameData/Beta/Plugins/Beta.dll")); File.Delete(Path.Combine(g, "OrbitalCoop/Server/Server.exe")); File.Delete(Path.Combine(g, "Ships/VAB/Demo.craft"));
            Put(g, "GameData/Alpha/a.cfg", "tuned by hand"); var n = Make(g, p).Repair(); Check(n == 4, "fixed " + n); Check(Get(g, "GameData/Alpha/a.cfg") == "tuned by hand", "tuned file lost"); Put(g, "GameData/Alpha/a.cfg", "alpha 1"); Installed(g, "1"); Check(Make(g, p).Repair() == 0, "second repair");
        });
        Test("power cut at every rename: nothing is ever lost", () =>
        {
            foreach (var update in new[] { false, true })
                foreach (var mode in new[] { "install", "restore" })
                    for (var at = 1; ; at++)
                    {
                        var g = NewGame("cut"); var first = Snapshot(g); if (update || mode == "restore") Make(g, MakePack(web, "1")).Install();
                        var p = MakePack(web, update ? "2" : "1"); var before = Snapshot(g); var n = 0; var died = false;
                        // The cut also hits the clean-up that would normally follow, so hide the journal from it and bring it back afterwards.
                        var journal = Path.Combine(g, "OrbitalCoop/swap.txt"); byte[] saved = null; 
                        Installer.PowerCut = () => { if (++n < at) return; saved = File.ReadAllBytes(journal); File.WriteAllText(journal, ""); throw new ThreadInterruptedException("power cut"); };
                        try { if (mode == "install") Make(g, p).Install(); else Make(g, p).Restore(); } catch (ThreadInterruptedException) { died = true; }
                        Installer.PowerCut = null; if (!died) { Check(at > 5, "too few renames"); break; }
                        File.WriteAllBytes(journal, saved);
                        var again = Make(g, p); Check(again.Interrupted, "journal missing"); again.Recover(); Check(Snapshot(g) == before, mode + " cut at " + at + " left a mess:\n" + Snapshot(g) + "\n--- expected\n" + before);
                        if (mode == "install") { again.Install(); Installed(g, update ? "2" : "1"); } again.Restore(); Check(Snapshot(g) == first, "restore after cut " + at);
                    }
        });
        Test("junk from the server is refused and nothing changes", () => { var g = NewGame("g4"); var p = MakePack(web, "1"); web.Junk.Add("alpha.zip"); var before = Snapshot(g); try { Make(g, p).Install(); Check(false, "accepted junk"); } catch (IOException e) { Check(e.Message.Contains("does not match"), e.Message); } finally { web.Junk.Clear(); } Check(Snapshot(g) == before, "changed"); });
        Test("cancel leaves the game alone", () => { var g = NewGame("g5"); var p = MakePack(web, "1"); web.Down = true; var c = new CancellationTokenSource(60); var before = Snapshot(g); try { Make(g, p, c.Token).Install(); Check(false, "ignored cancel"); } catch (OperationCanceledException) { } finally { web.Down = false; } Check(Snapshot(g) == before, "changed"); });
        Test("wrong folders are explained", () => { var g = NewGame("g6"); Put(g, "buildID64.txt", "build id = 02000"); Put(g, "readme.txt", "Version 1.8.1"); Check(Game.Problem(g).Contains("1.8.1"), Game.Problem(g)); Check(Game.Problem(_work).Contains("not a Kerbal"), "x"); Check(Game.Problem(Path.Combine(_work, "nope")).Contains("exist"), "y"); });
        Test("an archive cannot write outside the game", () => { foreach (var bad in new[] { "GameData/Evil/../../../x", "GameData/Evil/c:/x", "GameData/Evil/a\\..\\..\\..\\x" }) try { Placement.For(new Mod { Id = "Evil", Name = "Evil", Rules = new[] { new Rule { Find = "Evil", InstallTo = "GameData" } } }, new[] { bad }); Check(false, "accepted " + bad); } catch (InvalidDataException) { } });
        Test("Steam library file", () => { Put(_work, "steam/steamapps/libraryfolders.vdf", "\"libraryfolders\"\n{\n\"0\"\n{\n\"path\"\t\t\"D:\\\\Games\\\\Steam\"\n}\n}"); Check(Game.Libraries(Path.Combine(_work, "steam")).Contains(@"D:\Games\Steam"), "x"); });
    }

    static void Full(string[] a)
    {
        var pack = Pack.Load(File.ReadAllText(a[2]), "t"); var g = NewGame("full"); var dl = Path.Combine(g, "OrbitalCoop/Downloads"); Directory.CreateDirectory(dl);
        foreach (var f in Directory.GetFiles(a[3], "*.zip")) if (pack.Archives.Any(x => x.Sha256.ToLowerInvariant() + ".zip" == Path.GetFileName(f))) System.Diagnostics.Process.Start("ln", "\"" + f + "\" \"" + Path.Combine(dl, Path.GetFileName(f)) + "\"").WaitForExit();
        var i = new Installer(g, pack, File.ReadAllBytes(a[5]), () => File.OpenRead(a[4]), default(CancellationToken));
        var t = DateTime.Now; string last = ""; using (new Timer(_ => { if (i.Progress.Step != last) Console.WriteLine((DateTime.Now - t).TotalSeconds.ToString("0") + " s  " + (last = i.Progress.Step)); }, null, 0, 100)) i.Install();
        Console.WriteLine("pass  the whole pack: " + pack.Mods.Count + " mods in " + (DateTime.Now - t).TotalSeconds.ToString("0") + " s"); var bad = i.Verify(); Check(bad.Count == 0, bad.Count + " bad after install, like " + bad.FirstOrDefault()); Console.WriteLine("pass  every file verified");
    }

    static int Main(string[] a)
    {
        _work = a.Length > 1 ? a[1] : Path.Combine(Path.GetTempPath(), "orbital-tests"); Directory.CreateDirectory(_work);
        if (a[0] == "full") Test("full", () => Full(a)); else Quick();
        Console.WriteLine(_failed == 0 ? "all passed" : _failed + " failed"); return _failed;
    }
}
