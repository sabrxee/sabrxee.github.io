using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using OrbitalCoop.Core;

static class Program
{
    /// <summary>Delivers reliably but late and out of order, like the multiplayer mod's send queue.</summary>
    sealed class Net
    {
        readonly Random _r; readonly double _lag; public readonly List<Tuple<double, Pc, byte[]>> Air = new List<Tuple<double, Pc, byte[]>>(); public List<Pc> Pcs = new List<Pc>(); public double Now;
        public Net(int seed, double lag) { _r = new Random(seed); _lag = lag; }
        public void Send(Pc from, byte[] b) { foreach (var p in Pcs) if (p != from) Air.Add(Tuple.Create(Now + _r.NextDouble() * _lag, p, b)); }
        public void Deliver() { var due = Air.Where(a => a.Item1 <= Now).ToList(); foreach (var d in due) { Air.Remove(d); if (d.Item2.Online) d.Item2.Wire.Receive(d.Item3, Now, d.Item2.On); } }
    }
    sealed class Pc
    {
        public string Name; public FakeEditor Ed; public Wire Wire; public Session S; public SessionInfo Seen; public Net N; public bool Online = true;
        public Pc(string n, Net net, int seed) { Name = n; N = net; Ed = new FakeEditor(n, seed); Wire = new Wire(b => { if (Online) net.Send(this, b); }, (ulong)n.GetHashCode()); net.Pcs.Add(this); }
        public void On(Msg t, BinaryReader r) { if (t == Msg.Announce) Seen = Session.ReadAnnounce(r, N.Now); else if (S != null) S.Handle(t, r, N.Now); }
        public void Tick() { Ed.Step(); if (S != null) S.Tick(N.Now); }
    }
    static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }
    static void Run(Net n, double secs, Action act = null) { for (var end = n.Now + secs; n.Now < end;) { n.Now += 0.05; n.Deliver(); if (act != null) act(); foreach (var p in n.Pcs) if (p.Online) p.Tick(); } }

    static List<Pc> Start(Net n, int players, int seed)
    {
        var host = new Pc("Host", n, seed); host.Ed.Root = host.Ed.New("pod"); host.Ed.Root.Place();
        host.S = Session.Share("Host", "v1", host.Ed, host.Wire, n.Now, seed);
        var l = new List<Pc> { host };
        for (var i = 1; i < players; i++) { var g = new Pc("Guest" + i, n, seed * 31 + i); g.Ed.Root = g.Ed.New("junk"); l.Add(g); }
        Run(n, 5);
        foreach (var g in l.Skip(1)) { Check(g.Seen != null, "no announce"); g.S = Session.Join(g.Seen, g.Name, "v1", g.Ed, g.Wire, n.Now, seed * 7 + g.Name.Length + l.IndexOf(g) * 1000); }
        Run(n, 6);
        foreach (var g in l) Check(g.S.State == Session.Phase.Live, g.Name + " not live: " + g.S.EndReason);
        return l;
    }
    static void Settle(Net n, List<Pc> l)
    {
        foreach (var p in l) { p.Ed.Hand = null; p.Ed.Menu = null; }
        Run(n, 25);
        var h = l[0].S.Canon.Hash();
        foreach (var p in l)
        {
            Check(p.S.State == Session.Phase.Live, p.Name + " ended: " + p.S.EndReason);
            Check(p.S.Settled, p.Name + " never settled");
            Check(p.S.Canon.Hash() == h, p.Name + " diverged");
            Check(Shape(p.Ed.Root) == Shape(FakeEditor.Build(l[0].S.Canon)), p.Name + "'s editor shows a different rocket");
        }
        Check(l[0].S.Locks.Count == 0, "locks left over");
    }
    static string Shape(FakeEditor.P p) { return p.Id + ":" + p.Pos + ":" + p.Tweak + "(" + string.Join(",", p.Kids.OrderBy(k => k.Id).Select(Shape)) + ")"; }

    static int[] Fuzz(int seed)
    {
        var r = new Random(seed); var n = new Net(seed, 0.05 + r.NextDouble() * 1.2);
        var l = Start(n, 2 + r.Next(3), seed);
        var act = 0;
        Run(n, 60, () => { foreach (var p in l) if (r.Next(12) == 0 && !p.S.Loading) { p.Ed.RandomAction(p.S); act++; } });
        Settle(n, l);
        return new[] { act, l[0].S.Rev, l.Sum(p => p.Ed.Notes.Count(x => x.Contains("put back"))), l[0].S.Canon.Order.Count };
    }

    static void Main(string[] a)
    {
        var tests = new Dictionary<string, Action>
        {
            ["round trip and sanitize on every real craft"] = () =>
            {
                int n = 0, skipped = 0;
                foreach (var f in Directory.GetFiles(a[0], "*.craft"))
                {
                    var t = File.ReadAllText(f); if (!t.Contains("PART")) { skipped++; continue; }
                    var c = Craft.Parse(t); var h = c.Hash(); Check(Craft.Parse(c.ToText()).Hash() == h, f + " hash");
                    var before = c.Clone(); c.Sanitize(); if (c.Order.Count != before.Order.Count) throw new Exception(f + " lost parts: " + before.Order.Count + " to " + c.Order.Count);
                    var d = CraftOp.Diff(before, c); Check(d.IsEmpty, f + " sanitize changed " + string.Join(";", d.Changed.Take(1).SelectMany(x => x.Value.RemoveRel.Concat(x.Value.AddRel)).Select(x => x.Key + "=" + x.Value)));
                    n++;
                }
                Console.WriteLine("      (" + n + " craft, " + skipped + " without parts)");
            },
            ["edit survives the wire"] = () =>
            {
                var c = Craft.Parse(File.ReadAllText(Directory.GetFiles(a[0], "*.craft").OrderByDescending(f => new FileInfo(f).Length).First())); var d = c.Clone(); var kill = d.Order[d.Order.Count - 1]; d.Parts.Remove(kill); d.Order.Remove(kill); d.Sanitize(); d.Parts[d.Order[1]].Set("pos", "9,9,9");
                var op = CraftOp.Diff(c, d); var ms = new MemoryStream(); op.Write(new BinaryWriter(ms)); ms.Position = 0; CraftOp.Read(new BinaryReader(ms)).ApplyTo(c); Check(CraftOp.Diff(c, d).IsEmpty, "differs");
            },
            ["garbage on the wire is ignored"] = () =>
            {
                var w = new Wire(b => { }, 1); var r = new Random(5);
                for (var i = 0; i < 20000; i++) { var b = new byte[r.Next(60)]; r.NextBytes(b); if (b.Length > 2) { b[0] = (byte)'O'; b[1] = (byte)'C'; b[2] = 1; if (b.Length > 18) { b[15] = 0; b[16] = 0; b[17] = 1; b[18] = 0; } } try { w.Receive(b, i, (t, x) => { }); } catch (Exception e) when (e is InvalidDataException || e is EndOfStreamException) { } }
            },
            ["same node, same moment: one winner"] = () =>
            {
                var n = new Net(1, 0.4); var l = Start(n, 2, 1);
                foreach (var p in l) { var k = p.Ed.New("tank"); k.Node = "top"; k.Parent = p.Ed.Root; p.Ed.Root.Kids.Add(k); k.Place(); p.Ed.MarkDirty(); }
                Settle(n, l); Check(l[0].S.Canon.Order.Count == 2, "expected 2 parts"); Check(l.Sum(p => p.Ed.Notes.Count(x => x.Contains("just taken"))) == 1, "nobody was told");
            },
            ["a held part cannot be taken"] = () =>
            {
                var n = new Net(2, 0.1); var l = Start(n, 2, 2); var k = l[0].Ed.New("tank"); k.Surface = true; k.Parent = l[0].Ed.Root; l[0].Ed.Root.Kids.Add(k); k.Place(); l[0].Ed.MarkDirty(); Run(n, 5);
                l[0].Ed.Menu = l[0].Ed.Root.Kids[0]; Run(n, 2);
                Check(l[1].S.BlockedBy(k.Id) == "Host", "child not blocked"); Check(l[1].S.BlockedBy(l[1].Ed.Root.Id) == "Host", "parent of held part not blocked"); Check(l[0].S.BlockedBy(k.Id) == null, "own part blocked");
            },
            ["undo keeps my friend's work"] = () =>
            {
                var n = new Net(3, 0.1); var l = Start(n, 2, 3);
                foreach (var p in l) { var k = p.Ed.New("t" + p.Name); k.Surface = true; k.Parent = p.Ed.Root; p.Ed.Root.Kids.Add(k); k.Place(); p.Ed.MarkDirty(); Run(n, 4); }
                Check(l[0].S.CanUndo, "cannot undo"); l[0].S.Undo(); Settle(n, l); Check(l[0].Ed.Root.Kids.Count == 1 && l[0].Ed.Root.Kids[0].Kind == "tGuest1", "wrong part undone");
            },
            ["friend crashes while holding a part"] = () =>
            {
                var n = new Net(4, 0.1); var l = Start(n, 2, 4); l[1].Ed.Menu = l[1].Ed.Root; Run(n, 3); Check(l[0].S.BlockedBy(l[0].Ed.Root.Id) == "Guest1", "no lock");
                l[1].Online = false; Run(n, 35); Check(l[0].S.BlockedBy(l[0].Ed.Root.Id) == null, "lock stuck"); Run(n, 30); Check(l[0].S.Members.Count == 1, "still listed");
            },
            ["host crashes: guest keeps the rocket"] = () => { var n = new Net(5, 0.1); var l = Start(n, 2, 5); l[0].Online = false; Run(n, 65); Check(l[1].S.State == Session.Phase.Ended && l[1].S.EndReason.Contains("keep"), "no clean end"); Check(l[1].Ed.Root.Kind == "pod", "craft lost"); },
            ["wrong pack version is refused"] = () => { var n = new Net(6, 0.1); var l = Start(n, 2, 6); var g = new Pc("Late", n, 9); Run(n, 3); g.S = Session.Join(g.Seen, "Late", "v2", g.Ed, g.Wire, n.Now, 1); Run(n, 3); Check(g.S.EndReason.Contains("different versions"), "accepted"); Check(g.Ed.Backups == 0 && g.Ed.Loads == 0, "touched their craft"); },
            ["failed load ends cleanly"] = () => { var n = new Net(7, 0.1); var l = Start(n, 2, 7); var g = new Pc("Late", n, 9); g.Ed.BreakLoads = true; Run(n, 3); g.S = Session.Join(g.Seen, "Late", "v1", g.Ed, g.Wire, n.Now, 1); Run(n, 6); Check(g.S.EndReason.Contains("same mods"), g.S.EndReason); Check(g.Ed.Backups == 1, "no backup"); Run(n, 3); Check(l[0].S.State == Session.Phase.Live, "host died"); },
            ["a two minute freeze drops nobody"] = () => { foreach (var who in new[] { 0, 1 }) { var n = new Net(10, 0.1); var l = Start(n, 2, 10); l[who].S.Tick(n.Now + 120); n.Now += 120; if (who == 0) l[1].S.Tick(n.Now); else l[0].S.Tick(n.Now); Settle(n, l); Check(l[0].S.Members.Count == 2, "dropped"); } },
            ["opening another craft does not wipe my friend's"] = () => { foreach (var who in new[] { 0, 1 }) { var n = new Net(11, 0.1); var l = Start(n, 2, 11); for (var i = 0; i < 3; i++) { var k = l[0].Ed.New("tank"); k.Surface = true; k.Parent = l[0].Ed.Root; l[0].Ed.Root.Kids.Add(k); k.Place(); } l[0].Ed.MarkDirty(); Run(n, 5); var e = l[who].Ed; e.Root = e.New("other"); e.Root.Place(); e.MarkDirty(); Run(n, 5); Check(l[who].S.EndReason.Contains("different craft"), "stayed"); Check(l[1 - who].Ed.All.Count == 4 && e.All.Count == 1, "wiped"); } },
            ["leave and rejoin"] = () => { var n = new Net(8, 0.3); var l = Start(n, 2, 8); for (var i = 0; i < 4; i++) { l[1].S.Leave(); Run(n, 3); System.Threading.Thread.Sleep(20); l[1].S = Session.Join(l[1].Seen, "Guest1", "v1", l[1].Ed, l[1].Wire, n.Now, i); Run(n, 6); } Settle(n, l); },
            ["idle editors do not reload each other"] = () => { var n = new Net(9, 0.1); var l = Start(n, 3, 9); Settle(n, l); var before = l.Sum(p => p.Ed.Loads); foreach (var p in l) p.Ed.MarkDirty(); Run(n, 30, () => { foreach (var p in l) p.Ed.MarkDirty(); }); Check(l.Sum(p => p.Ed.Loads) == before, "reload storm: " + (l.Sum(p => p.Ed.Loads) - before)); },
        };
        CullTests.Add(tests);
        var failed = 0;
        foreach (var t in tests) { try { t.Value(); Console.WriteLine("pass  " + t.Key); } catch (Exception e) { failed++; Console.WriteLine("FAIL  " + t.Key + ": " + e.Message + "\n" + (a.Length > 2 ? e.StackTrace : "")); } }
        var runs = int.Parse(a[1]); var total = new long[4]; var bad = new List<string>(); var sw = Stopwatch.StartNew(); var done = 0;
        var from = a.Length > 2 ? int.Parse(a[2]) : 1;
        Parallel.For(from, from + runs, (i, st) => { if (sw.Elapsed.TotalSeconds > 50) { st.Stop(); return; } try { var x = Fuzz(i); lock (total) { done++; for (var k = 0; k < 4; k++) total[k] += x[k]; } } catch (Exception e) { lock (bad) bad.Add("seed " + i + ": " + e.Message); } });
        Console.WriteLine("fuzz: " + done + " sessions ok, " + bad.Count + " bad; " + total[0] + " actions, " + total[1] + " edits agreed, " + total[2] + " conflicts refused, avg " + total[3] / Math.Max(1, done) + " parts, " + sw.Elapsed.TotalSeconds.ToString("0") + "s");
        foreach (var g in bad.GroupBy(b => System.Text.RegularExpressions.Regex.Replace(b.Substring(b.IndexOf(':')), "[0-9]+", "#")).OrderByDescending(g => g.Count()).Take(8)) Console.WriteLine(g.Count() + "x " + g.First());
        Environment.Exit(failed + bad.Count == 0 ? 0 : 1);
    }
}
