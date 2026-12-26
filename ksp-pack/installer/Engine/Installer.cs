using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace OrbitalInstaller.Engine
{
    public sealed class Progress { public string Step = "", Detail = ""; public double Fraction; }

    /// <summary>
    /// Installs the pack so that the game folder is only ever "as before" or "fully installed".
    /// Everything is downloaded, checked and unpacked beside the game first. Then folders are swapped by renaming,
    /// with every rename written to a journal before it happens, so an interrupted swap is undone on the next start.
    /// Old mods, saves and craft are moved to a backup folder and never deleted.
    /// </summary>
    public sealed class Installer
    {
        public readonly string Root; readonly Pack _pack; readonly byte[] _plugin; readonly Func<Stream> _server; readonly CancellationToken _cancel;
        /// <summary>Tests set this to stop dead at a chosen rename, as a power cut would.</summary>
        internal static Action PowerCut = null;
        public readonly Progress Progress = new Progress();
        public Downloader Net { get; private set; }

        string Home { get { return Path.Combine(Root, "OrbitalCoop"); } }
        string Downloads { get { return Path.Combine(Home, "Downloads"); } }
        string Staging { get { return Path.Combine(Home, "Staging"); } }
        string JournalFile { get { return Path.Combine(Home, "swap.txt"); } }
        string ManifestFile { get { return Path.Combine(Home, "files.txt"); } }
        string StateFile { get { return Path.Combine(Home, "installed.txt"); } }
        string BackupNote { get { return Path.Combine(Home, "backup.txt"); } }
        string PackSaves { get { return Path.Combine(Home, "Pack saves"); } }
        static readonly string[] Keep = { "Squad", "SquadExpansion" };
        /// <summary>The game's own folders inside saves.</summary>
        static readonly string[] StockSaves = { "scenarios", "training", "missions", "tutorials", "test_missions" };
        /// <summary>Things you set up once in this pack that an update should not reset.</summary>
        static readonly string[] Carry = { "GameData/LunaMultiplayer/Data/settings.xml", "GameData/OrbitalCoop/PluginData" };

        public Installer(string root, Pack pack, byte[] plugin, Func<Stream> server, CancellationToken cancel) { Root = root; _pack = pack; _plugin = plugin; _server = server; _cancel = cancel; }

        public string InstalledId { get { try { return File.ReadAllText(StateFile).Trim(); } catch (IOException) { return null; } } }
        public bool HasBackup { get { return Backup() != null; } }
        public bool Interrupted { get { return Files.HasFile(JournalFile); } }

        string Backup()
        {
            try { var n = File.ReadAllText(BackupNote).Trim(); return n != "" && Directory.Exists(Path.Combine(Home, n)) ? Path.Combine(Home, n) : null; } catch (IOException) { return null; }
        }

        void Say(string step, string detail, double f) { Progress.Step = step; Progress.Detail = detail; Progress.Fraction = f; }

        /// <summary>Bytes that must be free before starting, counting what is already downloaded.</summary>
        public long SpaceNeeded()
        {
            long have = 0;
            if (Directory.Exists(Downloads)) have = new DirectoryInfo(Downloads).GetFiles().Sum(f => f.Length);
            return Math.Max(0, _pack.DownloadSize - have) + _pack.InstallSize + 600L * 1024 * 1024;
        }

        public string CheckSpace()
        {
            var need = SpaceNeeded();
            var free = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(Root))).AvailableFreeSpace;
            return free >= need ? null : string.Format(CultureInfo.InvariantCulture, "The drive with the game needs {0:0.0} GB free but has {1:0.0} GB.", need / 1e9, free / 1e9);
        }

        // ------------------------------------------------------------------ install

        public void Install()
        {
            Recover();
            Files.MakeDir(Home);
            Say("Downloading mods", "", 0);
            Net = new Downloader(Downloads, _cancel);
            using (new Timer(_ => { Progress.Fraction = 0.70 * Net.Done / Math.Max(1, _pack.DownloadSize); Progress.Detail = Net.Now; }, null, 0, 200)) Net.Fetch(_pack.Archives, 6);

            Say("Unpacking", "", 0.70);
            Files.Delete(Staging);
            var manifest = Unpack(_pack.Mods, null);
            AddOwnFiles(manifest);
            Files.MakeDir(Path.Combine(Staging, "saves"));

            _cancel.ThrowIfCancellationRequested();     // last chance to stop: from here on it is a few renames
            if (Game.Running()) throw new InvalidOperationException("Close Kerbal Space Program first, then try again.");
            Say("Swapping in the new mods", "Your old mods are being moved to a backup", 0.98);
            Swap(manifest);
            Say("Cleaning up", "", 0.995);
            try { Files.Delete(Downloads); Files.Delete(Staging); } catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { /* leftovers are harmless and are cleared next time */ }
            Say("Done", "", 1);
        }

        sealed class Entry { public long Size; public uint Crc; }

        /// <summary>Unpacks into the staging folder. With <paramref name="only"/>, just those files.</summary>
        SortedDictionary<string, string> Unpack(IEnumerable<Mod> mods, HashSet<string> only)
        {
            var owners = new ConcurrentDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var lines = new ConcurrentDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var folders = new ConcurrentDictionary<string, bool>(StringComparer.OrdinalIgnoreCase);
            var groups = mods.GroupBy(m => m.Archive).ToList();
            long total = Math.Max(1, groups.Sum(g => g.Key.Size)), done = 0;
            try
            {
                Parallel.ForEach(groups, new ParallelOptions { MaxDegreeOfParallelism = Math.Max(2, Math.Min(6, Environment.ProcessorCount)), CancellationToken = _cancel }, g =>
                {
                    using (var zip = new ZipArchive(new FileStream(Files.Long(Net.PathOf(g.Key)), FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 16), ZipArchiveMode.Read))
                    {
                        var names = zip.Entries.Select(e => e.FullName).ToList();
                        var want = new Dictionary<string, string>();
                        foreach (var mod in g)
                            foreach (var f in Placement.For(mod, names))
                            {
                                var who = owners.GetOrAdd(f.Value, mod.Id);
                                if (who != mod.Id) throw new InvalidDataException(mod.Name + " and " + who + " both bring " + f.Value);
                                want[f.Key] = f.Value;
                            }
                        var buf = new byte[1 << 18];
                        foreach (var e in zip.Entries)
                        {
                            string rel;
                            if (!want.TryGetValue(e.FullName, out rel)) continue;
                            if (only != null && !only.Contains(rel)) continue;
                            _cancel.ThrowIfCancellationRequested();
                            var to = Files.In(Staging, rel); var dir = Path.GetDirectoryName(to);
                            if (folders.TryAdd(dir, true)) Files.MakeDir(dir);
                            long size = 0; uint crc = 0;
                            using (var s = e.Open())
                            using (var o = new FileStream(Files.Long(to), FileMode.Create, FileAccess.Write, FileShare.None, 1 << 16))
                            {
                                int n;
                                while ((n = s.Read(buf, 0, buf.Length)) > 0) { o.Write(buf, 0, n); size += n; crc = Files.Crc(crc, buf, n); }
                            }
                            if (size != e.Length) throw new InvalidDataException(rel + " did not unpack fully");
                            lines[rel] = size + " " + crc.ToString("x8");
                        }
                    }
                    var d = Interlocked.Add(ref done, g.Key.Size);
                    Progress.Fraction = 0.70 + 0.27 * d / total; Progress.Detail = g.First().Name;
                });
            }
            catch (AggregateException e) { throw e.Flatten().InnerExceptions[0]; }
            return new SortedDictionary<string, string>(lines, StringComparer.OrdinalIgnoreCase);
        }

        void AddOwnFiles(SortedDictionary<string, string> manifest)
        {
            Own(manifest, "GameData/OrbitalCoop/Plugins/OrbitalCoop.dll", _plugin);
            Own(manifest, "GameData/OrbitalCoop/pack.txt", Encoding.ASCII.GetBytes(_pack.Id));
            using (var zip = new ZipArchive(_server(), ZipArchiveMode.Read))
                foreach (var e in zip.Entries)
                {
                    if (e.FullName.EndsWith("/")) continue;
                    if (e.FullName.Contains("..")) throw new InvalidDataException("Bad server archive");
                    using (var s = e.Open()) using (var m = new MemoryStream()) { s.CopyTo(m); Own(manifest, "OrbitalCoop/Server/" + e.FullName.Replace('\\', '/'), m.ToArray()); }
                }
        }
        void Own(SortedDictionary<string, string> manifest, string rel, byte[] data)
        {
            var to = Files.In(Staging, rel);
            Files.MakeDir(Path.GetDirectoryName(to));
            File.WriteAllBytes(Files.Long(to), data);
            manifest[rel] = data.Length + " " + Files.Crc(0, data, data.Length).ToString("x8");
        }

        // ------------------------------------------------------------------ the swap

        /// <summary>A list of renames that is either completed or undone.</summary>
        sealed class Moves
        {
            readonly string _root, _journal; readonly List<string[]> _made = new List<string[]>();
            public Moves(string root, string journal) { _root = root; _journal = journal; File.WriteAllText(journal, ""); }
            public void Do(string from, string to)
            {
                if (Installer.PowerCut != null) Installer.PowerCut();
                if (!Files.Has(from)) return;
                if (Files.Has(to)) throw new IOException("Already exists: " + to);
                using (var s = new FileStream(_journal, FileMode.Append, FileAccess.Write, FileShare.Read))
                {
                    var b = Encoding.UTF8.GetBytes(Rel(from) + "|" + Rel(to) + "\n");
                    s.Write(b, 0, b.Length); s.Flush(true);
                }
                _made.Add(new[] { from, to });
                Files.Move(from, to);
            }
            string Rel(string p) { return p.Substring(_root.Length).TrimStart('\\', '/'); }
            public void Commit() { File.Delete(_journal); }
        }

        /// <summary>Undoes a swap that did not finish. Safe to call at any time.</summary>
        public void Recover()
        {
            if (!Files.HasFile(JournalFile)) return;
            var lines = File.ReadAllLines(JournalFile, Encoding.UTF8).Where(l => l.Contains("|")).Reverse();
            foreach (var l in lines)
            {
                var p = l.Split('|'); string from = Path.Combine(Root, p[0]), to = Path.Combine(Root, p[1]);
                if (Files.Has(to) && !Files.Has(from)) Files.Move(to, from);
            }
            File.Delete(JournalFile);
        }

        void Swap(SortedDictionary<string, string> manifest)
        {
            var update = InstalledId != null;
            var stamp = DateTime.Now.ToString("yyyy-MM-dd HHmmss", CultureInfo.InvariantCulture);
            var away = Path.Combine(Home, (update ? "Previous pack " : "Backup ") + stamp);
            var old = update ? ReadManifest() : new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
            // Anything a player added on top of the pack is worth keeping, so then the previous copy stays.
            var extras = update && Directory.GetFileSystemEntries(Path.Combine(Root, "GameData")).Select(Path.GetFileName).Any(n => !Keep.Contains(n, StringComparer.OrdinalIgnoreCase) && !n.StartsWith("ModuleManager.", StringComparison.OrdinalIgnoreCase) && !old.Keys.Any(k => k.StartsWith("GameData/" + n, StringComparison.OrdinalIgnoreCase)));

            foreach (var c in Carry)
            {
                string from = Files.In(Root, c), to = Files.In(Staging, c);
                if (update && Files.HasFile(from)) { Files.MakeDir(Path.GetDirectoryName(to)); File.Copy(Files.Long(from), Files.Long(to), true); }
                else if (update && Files.HasDir(from)) { Files.MakeDir(to); foreach (var f in Directory.GetFiles(from)) File.Copy(f, Path.Combine(to, Path.GetFileName(f)), true); }
            }
            Files.Delete(ManifestFile + ".new");
            File.WriteAllLines(ManifestFile + ".new", manifest.Select(m => m.Value + " " + m.Key), new UTF8Encoding(false));

            if (!update) Files.Delete(BackupNote);
            var moves = new Moves(Root, JournalFile);
            try
            {
                Outgoing(moves, away, update);
                foreach (var p in Directory.GetFileSystemEntries(Path.Combine(Staging, "GameData"))) moves.Do(p, Path.Combine(Root, "GameData", Path.GetFileName(p)));
                moves.Do(Path.Combine(Home, "Server"), Path.Combine(away, "Server"));
                moves.Do(Path.Combine(Staging, "OrbitalCoop", "Server"), Path.Combine(Home, "Server"));
                // The pack's example craft go beside the game's own.
                foreach (var rel in manifest.Keys.Where(k => k.StartsWith("Ships/", StringComparison.OrdinalIgnoreCase)))
                {
                    var target = Files.In(Root, rel);
                    moves.Do(target, Files.In(away, rel));
                    moves.Do(Files.In(Staging, rel), target);
                }
                moves.Do(ManifestFile, Path.Combine(away, "files.txt"));
                moves.Do(ManifestFile + ".new", ManifestFile);
                File.WriteAllText(StateFile + ".new", _pack.Id); File.WriteAllText(BackupNote + ".new", Path.GetFileName(away));
                if (!update) moves.Do(BackupNote + ".new", BackupNote);
                moves.Do(StateFile, Path.Combine(away, "installed.txt"));
                moves.Do(StateFile + ".new", StateFile);
                moves.Commit();
            }
            catch { Recover(); throw; }
            Files.Delete(BackupNote + ".new");
            if (update && !extras) try { Files.Delete(away); } catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { }
        }

        /// <summary>Moves what is in the game now out of the way, and brings the pack's own saves back if there are any.</summary>
        void Outgoing(Moves moves, string away, bool update)
        {
            foreach (var p in Directory.GetFileSystemEntries(Path.Combine(Root, "GameData")))
                if (!Keep.Contains(Path.GetFileName(p), StringComparer.OrdinalIgnoreCase)) moves.Do(p, Path.Combine(away, "GameData", Path.GetFileName(p)));
            foreach (var f in new[] { "PartDatabase.cfg", "Physics.cfg" }) moves.Do(Path.Combine(Root, f), Path.Combine(away, f));   // the game writes fresh ones
            if (update)
            {
                foreach (var rel in ReadManifest().Keys.Where(k => k.StartsWith("Ships/", StringComparison.OrdinalIgnoreCase))) moves.Do(Files.In(Root, rel), Files.In(away, rel));
                return;
            }
            // A save made around Kerbin would throw its ships into deep space once the real planets are in. Put it away safely.
            MoveSaves(moves, Path.Combine(Root, "saves"), Path.Combine(away, "saves"));
            MoveSaves(moves, PackSaves, Path.Combine(Root, "saves"));
            if (File.Exists(Path.Combine(Root, "settings.cfg"))) { Files.MakeDir(away); File.Copy(Path.Combine(Root, "settings.cfg"), Path.Combine(away, "settings.cfg"), true); }
        }

        static void MoveSaves(Moves moves, string from, string to)
        {
            if (!Directory.Exists(from)) return;
            foreach (var p in Directory.GetDirectories(from))
                if (!StockSaves.Contains(Path.GetFileName(p), StringComparer.OrdinalIgnoreCase)) moves.Do(p, Path.Combine(to, Path.GetFileName(p)));
        }

        // ------------------------------------------------------------------ restore

        /// <summary>Puts the game back exactly as it was before the pack. The pack's own saves are kept for a later reinstall.</summary>
        public void Restore()
        {
            Recover();
            var backup = Backup();
            if (backup == null) throw new InvalidOperationException("There is no backup to restore.");
            if (Game.Running()) throw new InvalidOperationException("Close Kerbal Space Program first, then try again.");
            Say("Restoring your old mods", "", 0.2);
            var gone = Path.Combine(Home, "Removed pack " + DateTime.Now.ToString("yyyy-MM-dd HHmmss", CultureInfo.InvariantCulture));
            var moves = new Moves(Root, JournalFile);
            try
            {
                foreach (var p in Directory.GetFileSystemEntries(Path.Combine(Root, "GameData")))
                    if (!Keep.Contains(Path.GetFileName(p), StringComparer.OrdinalIgnoreCase)) moves.Do(p, Path.Combine(gone, "GameData", Path.GetFileName(p)));
                foreach (var f in new[] { "PartDatabase.cfg", "Physics.cfg" }) moves.Do(Path.Combine(Root, f), Path.Combine(gone, f));
                foreach (var rel in ReadManifest().Keys.Where(k => k.StartsWith("Ships/", StringComparison.OrdinalIgnoreCase))) moves.Do(Files.In(Root, rel), Files.In(gone, rel));
                MoveSaves(moves, Path.Combine(Root, "saves"), PackSaves);
                Say("Restoring your old mods", "", 0.6);
                foreach (var part in new[] { "GameData", "saves" })
                    if (Directory.Exists(Path.Combine(backup, part))) foreach (var p in Directory.GetFileSystemEntries(Path.Combine(backup, part))) moves.Do(p, Path.Combine(Root, part, Path.GetFileName(p)));
                foreach (var f in new[] { "PartDatabase.cfg", "Physics.cfg" }) moves.Do(Path.Combine(backup, f), Path.Combine(Root, f));
                if (Directory.Exists(Path.Combine(backup, "Ships")))
                    foreach (var f in Directory.GetFiles(Path.Combine(backup, "Ships"), "*", SearchOption.AllDirectories)) moves.Do(f, Path.Combine(Root, f.Substring(backup.Length + 1)));
                moves.Do(Path.Combine(Home, "Server"), Path.Combine(gone, "Server"));
                moves.Do(ManifestFile, Path.Combine(gone, "files.txt"));
                moves.Do(StateFile, Path.Combine(gone, "installed.txt"));
                moves.Do(BackupNote, Path.Combine(gone, "backup.txt"));
                if (File.Exists(Path.Combine(backup, "settings.cfg"))) File.Copy(Path.Combine(backup, "settings.cfg"), Path.Combine(Root, "settings.cfg"), true);
                moves.Commit();
            }
            catch { Recover(); throw; }
            Say("Cleaning up", "", 0.9);
            try { Files.Delete(gone); if (Directory.GetFiles(backup, "*", SearchOption.AllDirectories).All(f => Path.GetFileName(f) == "settings.cfg")) Files.Delete(backup); } catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { }
            Say("Done", "", 1);
        }

        // ------------------------------------------------------------------ verify and repair

        Dictionary<string, Entry> ReadManifest()
        {
            var d = new Dictionary<string, Entry>(StringComparer.OrdinalIgnoreCase);
            if (!File.Exists(ManifestFile)) return d;
            foreach (var l in File.ReadAllLines(ManifestFile, Encoding.UTF8)) { var p = l.Split(new[] { ' ' }, 3); if (p.Length == 3) d[p[2]] = new Entry { Size = long.Parse(p[0]), Crc = uint.Parse(p[1], NumberStyles.HexNumber) }; }
            return d;
        }

        /// <summary>Files that are missing or damaged. Settings files a mod rewrites for itself do not count.</summary>
        public List<string> Verify()
        {
            var all = ReadManifest().ToList(); var bad = new ConcurrentBag<string>(); long total = Math.Max(1, all.Sum(e => e.Value.Size)), done = 0;
            Parallel.ForEach(all, new ParallelOptions { MaxDegreeOfParallelism = 4, CancellationToken = _cancel }, e =>
            {
                var p = Files.In(Root, e.Key);
                var info = new FileInfo(Files.Long(p));
                var text = e.Key.EndsWith(".cfg", StringComparison.OrdinalIgnoreCase) || e.Key.EndsWith(".xml", StringComparison.OrdinalIgnoreCase) || e.Key.IndexOf("/PluginData/", StringComparison.OrdinalIgnoreCase) >= 0;
                if (!info.Exists || (!text && (info.Length != e.Value.Size || Files.CrcOf(p) != e.Value.Crc))) bad.Add(e.Key);
                var d = Interlocked.Add(ref done, e.Value.Size);
                Progress.Fraction = 0.5 * d / total;
            });
            return bad.OrderBy(b => b).ToList();
        }

        /// <summary>Checks every file and fetches only what is needed to fix the bad ones. Returns how many were fixed.</summary>
        public int Repair()
        {
            Recover();
            if (Game.Running()) throw new InvalidOperationException("Close Kerbal Space Program first, then try again.");
            if (InstalledId != _pack.Id) { Install(); return -1; }
            Say("Checking every file", "", 0);
            var bad = new HashSet<string>(Verify(), StringComparer.OrdinalIgnoreCase);
            if (bad.Count == 0) { Say("Done", "", 1); return 0; }
            // Mods whose folder holds a bad file. If a rule renames things this may pick one archive too many, never one too few.
            Net = new Downloader(Downloads, _cancel);
            var mods = _pack.Mods.Where(m => bad.Any(b => MayOwn(m, b))).ToList();
            Say("Downloading " + bad.Count + " damaged or missing files", "", 0.5);
            Net.Fetch(mods.Select(m => m.Archive).Distinct(), 6);
            Files.Delete(Staging);
            var got = Unpack(mods, bad);
            var own = new SortedDictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            AddOwnFiles(own);
            Say("Putting files back", "", 0.98);
            foreach (var b in bad)
            {
                if (!got.ContainsKey(b) && !own.ContainsKey(b)) throw new InvalidDataException("Could not find " + b + " in the pack");
                var to = Files.In(Root, b);
                Files.Delete(to);
                Files.Move(Files.In(Staging, b), to);
            }
            try { Files.Delete(Staging); Files.Delete(Downloads); } catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { }
            Say("Done", "", 1);
            return bad.Count;
        }

        static bool MayOwn(Mod m, string file)
        {
            foreach (var r in m.Rules)
            {
                var to = r.InstallTo.Trim('/') + "/";
                if (!file.StartsWith(to, StringComparison.OrdinalIgnoreCase)) continue;
                var name = r.As ?? (r.Find ?? r.File ?? "").Split('/').Last();
                if (name == "" || (file.Substring(to.Length) + "/").StartsWith(name + "/", StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        public string ServerExe { get { return Path.Combine(Home, "Server", "Server.exe"); } }
    }
}
