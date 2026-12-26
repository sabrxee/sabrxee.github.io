using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using OrbitalCoop.Core;

/// <summary>Stands in for KSP's editor: a live part tree that saves and loads craft text the way the game does,
/// including its annoying habits (fresh instance IDs, reformatted numbers, modules that rewrite their own data).</summary>
public sealed class FakeEditor : IEditor
{
    public sealed class P
    {
        public uint Id; public string Kind; public P Parent; public List<P> Kids = new List<P>(); public int Offset, Pos, Tweak; public string Node; public bool Surface;
        public IEnumerable<P> Tree() { yield return this; foreach (var k in Kids) foreach (var t in k.Tree()) yield return t; }
        public void Place() { Pos = (Parent == null ? 0 : Parent.Pos) + Offset; foreach (var k in Kids) k.Place(); }
    }
    static readonly string[] Nodes = { "top", "bottom", "left", "right" };
    public P Root, Hand; public P Menu;
    readonly Random _r; readonly string _me;
    uint _instance; bool _dirty; int _loadDelay = -1; string _loadText; bool? _done;
    readonly HashSet<uint> _touched = new HashSet<uint>();
    public List<string> Notes = new List<string>(); public int Loads, Backups; public bool BreakLoads;
    public FakeEditor(string me, int seed) { _me = me; _r = new Random(seed); _instance = 100; } // same start on every PC: IDs WILL collide

    public string Facility { get { return "VAB"; } }
    public bool Idle { get { return Hand == null && Menu == null; } }
    public bool Dirty { get { return _dirty; } }
    public HashSet<uint> Touched { get { return _touched; } }
    public void ClearTouched() { _touched.Clear(); }
    public bool? LoadFinished { get { return _done; } }
    public void BackupOwnCraft() { Backups++; }
    public void Notify(string t) { Notes.Add(t); }
    public HashSet<uint> Held { get { var h = new HashSet<uint>(); if (Hand != null) foreach (var p in Hand.Tree()) h.Add(p.Id); if (Menu != null) h.Add(Menu.Id); return h; } }

    public P New(string kind) { return new P { Id = _instance++, Kind = kind, Offset = _r.Next(1, 9) }; }
    public List<P> All { get { return Root == null ? new List<P>() : Root.Tree().ToList(); } }

    public string Capture(ICollection<uint> known, Func<uint> newId)
    {
        _dirty = false;
        if (Root == null) return null;
        var seen = new HashSet<uint>();
        foreach (var p in All) if (!known.Contains(p.Id) || !seen.Add(p.Id)) { p.Id = newId(); seen.Add(p.Id); _touched.Add(p.Id); }
        var sb = new StringBuilder("ShipConstruct\n{\nship = Test\nsize = " + _r.Next() + "\n");
        var stage = 0;
        foreach (var p in All)
        {
            sb.Append("PART\n{\npart = " + p.Kind + "_" + p.Id + "\npersistentId = " + _r.Next() + "\npos = " + p.Pos + "\nattPos = " + p.Offset + "\ntweak = " + p.Tweak + "\nsqor = " + stage++ + "\n");
            foreach (var k in p.Kids) sb.Append("link = " + k.Kind + "_" + k.Id + "\n");
            foreach (var n in Nodes)
            {
                var on = p.Kids.FirstOrDefault(k => !k.Surface && k.Node == n);
                sb.Append("attN = " + n + "," + (on == null ? "Null_0" : on.Kind + "_" + on.Id) + "_0|" + (_r.Next(2) == 0 ? "0.19" : "0.1900001") + "|0\n");
            }
            if (p.Parent != null && p.Surface) sb.Append("srfN = srfAttach," + p.Parent.Kind + "_" + p.Parent.Id + "\n");
            if (p.Parent != null && !p.Surface) sb.Append("attN = up," + p.Parent.Kind + "_" + p.Parent.Id + "_0|-1|" + p.Node + "\n");
            sb.Append("MODULE\n{\nname = Chatty\nclock = " + _r.Next() + "\n}\nMODULE\n{\nname = Tank\nfuel = " + p.Tweak + "\n}\n}\n");
        }
        return sb.Append("}\n").ToString();
    }

    public void BeginLoad(Craft c) { if (!Idle) throw new Exception("loaded while busy"); _loadText = c.ToText(); _loadDelay = _r.Next(0, 4); _done = null; }
    public void Step()
    {
        if (_loadDelay < 0 || _loadDelay-- > 0) return;
        Loads++;
        if (BreakLoads) { _done = false; return; }
        Root = Build(Craft.Parse(_loadText)); _dirty = true; _done = true;
    }

    public static P Build(Craft c)
    {
        var by = new Dictionary<uint, P>();
        foreach (var id in c.Order)
        {
            var n = c.Parts[id];
            by[id] = new P { Id = id, Kind = n.Get("part").Split('_')[0], Pos = int.Parse(n.Get("pos")), Offset = int.Parse(n.Get("attPos")), Tweak = int.Parse(n.Nodes[1].Get("fuel")) };
            if (n.Get("tweak") != n.Nodes[1].Get("fuel")) throw new Exception("part and module disagree");
        }
        foreach (var id in c.Order)
        {
            var used = new HashSet<string>();
            foreach (var v in c.Parts[id].Values)
            {
                uint o;
                if (!Craft.TryReference(v.Key, v.Value, out o) || v.Key == "part") continue;
                if (!by.ContainsKey(o)) throw new Exception("dangling " + v.Key + " = " + v.Value);
                if (v.Key == "attN" && !used.Add(Craft.NodeName(v.Value))) throw new Exception("two parts on one node");
                if (v.Key == "link") { if (by[o].Parent != null) throw new Exception("two parents"); by[o].Parent = by[id]; by[id].Kids.Add(by[o]); }
                if (v.Key == "srfN") by[o == 0 ? id : id].Surface = true;
                if (v.Key == "attN" && Craft.NodeName(v.Value) == "up") by[id].Node = v.Value.Split('|')[2];
            }
        }
        var root = by[c.Root];
        if (root.Tree().Count() != by.Count) throw new Exception("unreachable parts");
        foreach (var p in by.Values)
        {
            if (p.Parent == null) continue;
            if (p.Pos != p.Parent.Pos + p.Offset) throw new Exception("part " + p.Id + " floats: " + p.Pos + " vs " + p.Parent.Pos + "+" + p.Offset);
            if (!p.Surface && !c.Parts[p.Parent.Id].Values.Any(v => v.Key == "attN" && Craft.NodeName(v.Value) == p.Node && Craft.TryPartIdOf(v.Value) == p.Id)) throw new Exception("one-sided node link");
        }
        return root;
    }

    public void MarkDirty() { _dirty = true; }

    // ---- things a player does
    P Pick() { var a = All; return a[_r.Next(a.Count)]; }
    void Attach(P part, P to)
    {
        part.Surface = _r.Next(2) == 0;
        var free = Nodes.Where(n => to.Kids.All(k => k.Surface || k.Node != n)).ToList();
        if (free.Count == 0) part.Surface = true;
        part.Node = part.Surface ? null : free[_r.Next(free.Count)];
        part.Parent = to; to.Kids.Add(part); part.Offset = _r.Next(1, 9); part.Place(); Touch(part);
    }
    void Touch(P p) { foreach (var x in p.Tree()) _touched.Add(x.Id); _dirty = true; }

    public void RandomAction(Session s)
    {
        if (Menu != null) { if (_r.Next(3) == 0) { Menu.Tweak++; Touch(Menu); } Menu = null; return; }
        if (Hand != null)
        {
            if (_r.Next(6) == 0) { Hand = null; _dirty = true; return; }          // thrown away
            Attach(Hand, Pick()); Hand = null; return;
        }
        var p = Pick();
        switch (_r.Next(5))
        {
            case 0: case 1: Attach(New("tank"), p); break;
            case 2:
                if (p.Parent == null || s.BlockedBy(p.Id) != null) return;
                p.Parent.Kids.Remove(p); p.Parent = null; Hand = p; Touch(p); break;
            case 3: if (s.BlockedBy(p.Id) == null) Menu = p; break;
            case 4: s.Undo(); break;
        }
    }
}
