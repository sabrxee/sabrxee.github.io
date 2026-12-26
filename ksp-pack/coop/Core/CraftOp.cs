using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace OrbitalCoop.Core
{
    public sealed class PartPatch
    {
        public readonly List<KeyValuePair<string, string>> Set = new List<KeyValuePair<string, string>>();
        public readonly List<string> Unset = new List<string>();
        public readonly List<KeyValuePair<string, string>> AddRel = new List<KeyValuePair<string, string>>();
        public readonly List<KeyValuePair<string, string>> RemoveRel = new List<KeyValuePair<string, string>>();
        public List<CraftNode> Children;   // null when modules, resources and actions did not change

        /// <summary>True when the part itself was edited, as opposed to its staging number or what is attached to it.</summary>
        public bool IsHard { get { return Children != null || Unset.Count > 0 || Set.Any(s => !Craft.IsStaging(s.Key)); } }
        public bool Moves { get { return Set.Any(s => s.Key == "pos" || s.Key == "rot"); } }
        public bool IsEmpty { get { return Set.Count + Unset.Count + AddRel.Count + RemoveRel.Count == 0 && Children == null; } }
    }

    /// <summary>One edit to a craft: what one player changed between two looks at their own editor.</summary>
    public sealed class CraftOp
    {
        public uint Root;                                   // 0 = root unchanged
        public readonly List<KeyValuePair<string, string>> Header = new List<KeyValuePair<string, string>>();
        public readonly List<uint> Removed = new List<uint>();
        public readonly List<CraftNode> Added = new List<CraftNode>();
        public readonly Dictionary<uint, PartPatch> Changed = new Dictionary<uint, PartPatch>();

        public bool IsEmpty { get { return Root == 0 && Header.Count == 0 && Removed.Count == 0 && Added.Count == 0 && Changed.Count == 0; } }

        public static CraftOp Diff(Craft from, Craft to)
        {
            var op = new CraftOp();
            foreach (var v in to.Header.Values)
                if (!Craft.IsVolatileHeader(v.Key) && from.Header.Get(v.Key) != v.Value) op.Header.Add(v);
            if (from.Root != to.Root) op.Root = to.Root;
            foreach (var id in from.Order) if (!to.Parts.ContainsKey(id)) op.Removed.Add(id);
            foreach (var id in to.Order)
            {
                CraftNode old;
                var now = to.Parts[id];
                if (!from.Parts.TryGetValue(id, out old)) { op.Added.Add(now.Clone()); continue; }
                var p = DiffPart(old, now);
                if (!p.IsEmpty) op.Changed[id] = p;
            }
            return op;
        }

        static PartPatch DiffPart(CraftNode old, CraftNode now)
        {
            var p = new PartPatch();
            foreach (var v in now.Values)
                if (!Craft.IsRelation(v.Key) && !Craft.IsVolatile(v.Key) && old.Get(v.Key) != v.Value) p.Set.Add(v);
            foreach (var v in old.Values)
                if (!Craft.IsRelation(v.Key) && !Craft.IsVolatile(v.Key) && now.Get(v.Key) == null) p.Unset.Add(v.Key);
            foreach (var v in now.Values) if (Craft.IsRelation(v.Key) && !old.Values.Contains(v)) p.AddRel.Add(v);
            foreach (var v in old.Values) if (Craft.IsRelation(v.Key) && !now.Values.Contains(v)) p.RemoveRel.Add(v);
            var same = old.Nodes.Count == now.Nodes.Count;
            for (var i = 0; same && i < now.Nodes.Count; i++) same = CraftNode.SameContent(old.Nodes[i], now.Nodes[i]);
            if (!same) p.Children = now.Nodes.Select(n => n.Clone()).ToList();
            return p;
        }

        /// <summary>
        /// Drops module chatter on parts the player never touched, and the whole edit if only chatter is left.
        /// Many mods rewrite their saved module data by themselves; without this both editors would keep reloading.
        /// </summary>
        public void DropNoise(ICollection<uint> touched)
        {
            foreach (var kv in Changed.ToList())
            {
                var p = kv.Value;
                if (touched.Contains(kv.Key)) continue;
                var inner = p.Children;
                p.Children = null;
                if (p.IsHard) p.Children = inner;
                else
                    foreach (var add in p.AddRel.ToList())
                    {
                        // The same attachment written with different digits is not a change either.
                        var same = RelationId(add);
                        if (p.RemoveRel.RemoveAll(r => RelationId(r) == same) > 0) p.AddRel.Remove(add);
                    }
                if (kv.Value.IsEmpty) Changed.Remove(kv.Key);
            }
        }

        /// <summary>Applies the edit. Same input gives the same output on every computer.</summary>
        public void ApplyTo(Craft c)
        {
            foreach (var h in Header) c.Header.Set(h.Key, h.Value);
            foreach (var id in Removed) if (c.Parts.Remove(id)) c.Order.Remove(id);
            foreach (var n in Added)
            {
                uint id;
                if (!Craft.TryPartId(n.Get("part"), out id)) throw new InvalidDataException("Bad part ID in edit");
                if (!c.Parts.ContainsKey(id)) c.Order.Add(id);
                c.Parts[id] = n.Clone();
            }
            foreach (var kv in Changed)
            {
                CraftNode n;
                if (!c.Parts.TryGetValue(kv.Key, out n)) continue;
                foreach (var k in kv.Value.Unset) n.Values.RemoveAll(v => v.Key == k);
                foreach (var s in kv.Value.Set) n.Set(s.Key, s.Value);
                // Match relations by meaning, not text: number formatting can differ after a load.
                foreach (var r in kv.Value.RemoveRel) { var gone = RelationId(r); n.Values.RemoveAll(v => RelationId(v) == gone); }
                foreach (var a in kv.Value.AddRel)
                {
                    uint to;
                    var empty = !Craft.TryReference(a.Key, a.Value, out to);
                    if (a.Key == "attN")
                    {
                        var node = Craft.NodeName(a.Value);
                        if (empty && n.Values.Any(v => v.Key == "attN" && Craft.NodeName(v.Value) == node)) continue;
                        uint x;
                        if (!empty) n.Values.RemoveAll(v => v.Key == "attN" && Craft.NodeName(v.Value) == node && !Craft.TryReference("attN", v.Value, out x));
                    }
                    var same = RelationId(a);
                    if (!n.Values.Any(v => RelationId(v) == same)) n.Values.Add(a);
                }
                if (kv.Value.Children != null) { n.Nodes.Clear(); n.Nodes.AddRange(kv.Value.Children.Select(x => x.Clone())); }
            }
            if (Root != 0) c.Root = Root;
            c.Sanitize();
        }

        static string RelationId(KeyValuePair<string, string> v)
        {
            if (!Craft.IsRelation(v.Key)) return null;
            uint to;
            Craft.TryReference(v.Key, v.Value, out to);
            return v.Key + "|" + (v.Key == "attN" ? Craft.NodeName(v.Value) : "") + "|" + to;
        }

        // ---- wire format

        public void Write(BinaryWriter w)
        {
            w.Write(Root);
            Pairs(w, Header);
            w.Write(Removed.Count); foreach (var r in Removed) w.Write(r);
            w.Write(Added.Count); foreach (var a in Added) w.Write(a.ToText(true));
            w.Write(Changed.Count);
            foreach (var kv in Changed)
            {
                var p = kv.Value;
                w.Write(kv.Key);
                Pairs(w, p.Set);
                w.Write(p.Unset.Count); foreach (var u in p.Unset) w.Write(u);
                Pairs(w, p.AddRel); Pairs(w, p.RemoveRel);
                w.Write(p.Children == null ? -1 : p.Children.Count);
                if (p.Children != null) foreach (var n in p.Children) w.Write(n.ToText(true));
            }
        }

        public static CraftOp Read(BinaryReader r)
        {
            var op = new CraftOp { Root = r.ReadUInt32() };
            Pairs(r, op.Header);
            for (int i = 0, n = Count(r); i < n; i++) op.Removed.Add(r.ReadUInt32());
            for (int i = 0, n = Count(r); i < n; i++) op.Added.Add(OneNode(r.ReadString()));
            for (int i = 0, n = Count(r); i < n; i++)
            {
                var p = new PartPatch();
                var id = r.ReadUInt32();
                Pairs(r, p.Set);
                for (int j = 0, m = Count(r); j < m; j++) p.Unset.Add(r.ReadString());
                Pairs(r, p.AddRel); Pairs(r, p.RemoveRel);
                var kids = r.ReadInt32();
                if (kids > 100000) throw new InvalidDataException("Edit is too large");
                if (kids >= 0) { p.Children = new List<CraftNode>(); for (var j = 0; j < kids; j++) p.Children.Add(OneNode(r.ReadString())); }
                op.Changed[id] = p;
            }
            return op;
        }

        static CraftNode OneNode(string text)
        {
            var root = CraftNode.Parse("X\n{\n}\n" + text);   // the dummy keeps Parse from unwrapping
            if (root.Nodes.Count != 2) throw new InvalidDataException("Bad node in edit");
            return root.Nodes[1];
        }
        static int Count(BinaryReader r)
        {
            var n = r.ReadInt32();
            if (n < 0 || n > 100000) throw new InvalidDataException("Edit is too large");
            return n;
        }
        static void Pairs(BinaryWriter w, List<KeyValuePair<string, string>> l) { w.Write(l.Count); foreach (var v in l) { w.Write(v.Key); w.Write(v.Value); } }
        static void Pairs(BinaryReader r, List<KeyValuePair<string, string>> l)
        {
            for (int i = 0, n = Count(r); i < n; i++) { var k = r.ReadString(); l.Add(new KeyValuePair<string, string>(k, r.ReadString())); }
        }
    }
}
