using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace OrbitalCoop.Core
{
    /// <summary>A craft as an ordered set of PART nodes keyed by craft ID.</summary>
    public sealed class Craft
    {
        public readonly CraftNode Header = new CraftNode("");
        /// <summary>The part nothing links to. Not always the first one listed: re-rooting a craft leaves the order alone.</summary>
        public uint Root;
        public readonly List<uint> Order = new List<uint>();
        public readonly Dictionary<uint, CraftNode> Parts = new Dictionary<uint, CraftNode>();

        /// <summary>Keys that describe a relation to another part and may appear several times.</summary>
        public static bool IsRelation(string key) { return key == "link" || key == "sym" || key == "attN" || key == "srfN"; }

        /// <summary>Staging numbers shift on many parts whenever anything is added, so they never count as a real edit.</summary>
        public static bool IsStaging(string key) { return key == "istg" || key == "dstg" || key == "sidx" || key == "sqor" || key == "sepI"; }

        /// <summary>Values the game regenerates on each computer.</summary>
        public static bool IsVolatile(string key) { return key == "persistentId"; }

        public static bool IsVolatileHeader(string key) { return key == "persistentId" || key == "size" || key == "version" || key == "steamPublishedFileId"; }

        public static Craft Parse(string text)
        {
            var root = CraftNode.Parse(text);
            var c = new Craft();
            c.Header.Values.AddRange(root.Values);
            foreach (var n in root.Nodes)
            {
                if (n.Name != "PART") { c.Header.Nodes.Add(n); continue; }
                uint id;
                if (!TryPartId(n.Get("part"), out id)) throw new InvalidDataException("A part has no readable ID: " + n.Get("part"));
                if (c.Parts.ContainsKey(id)) throw new InvalidDataException("Two parts share the ID " + id);
                c.Parts[id] = n;
                c.Order.Add(id);
            }
            c.Root = c.FindRoot();
            return c;
        }

        uint FindRoot()
        {
            var linked = new HashSet<uint>();
            foreach (var id in Order) foreach (var k in Children(id)) linked.Add(k);
            uint best = 0; var size = 0;
            foreach (var id in Order)
            {
                if (linked.Contains(id)) continue;
                var n = Subtree(id).Count;
                if (n > size) { size = n; best = id; }
            }
            return best != 0 || Order.Count == 0 ? best : Order[0];
        }

        public string ToText()
        {
            var sb = new StringBuilder();
            foreach (var v in Header.Values) sb.Append(v.Key).Append(" = ").Append(v.Value).Append("\r\n");
            foreach (var n in Header.Nodes) n.Write(sb, 0, true);
            foreach (var id in Order) Parts[id].Write(sb, 0, true);
            return sb.ToString();
        }

        public Craft Clone()
        {
            var c = new Craft { Root = Root };
            c.Header.Values.AddRange(Header.Values);
            foreach (var n in Header.Nodes) c.Header.Nodes.Add(n.Clone());
            foreach (var id in Order) { c.Order.Add(id); c.Parts[id] = Parts[id].Clone(); }
            return c;
        }

        /// <summary>FNV-1a over everything that matters. Both sides compare it to be sure they hold the same rocket.</summary>
        public ulong Hash()
        {
            unchecked
            {
                var h = 14695981039346656037UL;
                foreach (var ch in ToText()) { h ^= ch; h *= 1099511628211UL; }
                return h;
            }
        }

        // ---- references: "partName_4294012345"; part names never contain '_' in craft files (KSP writes '.')

        public static bool TryPartId(string token, out uint id)
        {
            id = 0;
            if (token == null) return false;
            var us = token.IndexOf('_');
            if (us < 0) return false;
            var end = us + 1;
            while (end < token.Length && token[end] >= '0' && token[end] <= '9') end++;
            return end > us + 1 && uint.TryParse(token.Substring(us + 1, end - us - 1), out id);
        }

        /// <summary>The part a relation value points at, or false when it is an empty node ("Null_0").</summary>
        public static bool TryReference(string key, string value, out uint id)
        {
            id = 0;
            var s = value;
            if (key == "attN" || key == "srfN")
            {
                var comma = value.IndexOf(',');
                if (comma < 0) return false;
                s = value.Substring(comma + 1).TrimStart();
            }
            return !s.StartsWith("Null", StringComparison.OrdinalIgnoreCase) && TryPartId(s, out id) && id != 0;
        }

        public static uint TryPartIdOf(string attN) { uint id; TryReference("attN", attN, out id); return id; }

        public static string NodeName(string attN)
        {
            var comma = attN.IndexOf(',');
            return comma < 0 ? attN : attN.Substring(0, comma).Trim();
        }

        public IEnumerable<uint> Children(uint id)
        {
            CraftNode n;
            if (!Parts.TryGetValue(id, out n)) yield break;
            foreach (var v in n.Values)
            {
                uint c;
                if (v.Key == "link" && TryReference("link", v.Value, out c) && Parts.ContainsKey(c)) yield return c;
            }
        }

        public HashSet<uint> Subtree(uint id)
        {
            var seen = new HashSet<uint>();
            var todo = new Stack<uint>();
            if (Parts.ContainsKey(id)) todo.Push(id);
            while (todo.Count > 0)
            {
                var x = todo.Pop();
                if (!seen.Add(x)) continue;
                foreach (var c in Children(x)) todo.Push(c);
            }
            return seen;
        }

        /// <summary>
        /// Makes the craft loadable whatever was merged into it: one parent per part, no dangling references,
        /// nothing unreachable from the root. Deterministic, so every computer ends with the same bytes.
        /// </summary>
        public void Sanitize()
        {
            if (Order.Count == 0) return;
            if (!Parts.ContainsKey(Root)) Root = FindRoot();
            var reached = new HashSet<uint> { Root };
            var queue = new Queue<uint>();
            queue.Enqueue(Root);
            while (queue.Count > 0)
            {
                var id = queue.Dequeue();
                Parts[id].Values.RemoveAll(v =>
                {
                    uint c;
                    if (v.Key != "link") return false;
                    if (!TryReference("link", v.Value, out c) || !Parts.ContainsKey(c) || !reached.Add(c)) return true;
                    queue.Enqueue(c);
                    return false;
                });
            }
            foreach (var id in Order) if (!reached.Contains(id)) Parts.Remove(id);
            Order.RemoveAll(id => !reached.Contains(id));
            foreach (var id in Order)
            {
                var n = Parts[id];
                for (var i = n.Values.Count - 1; i >= 0; i--)
                {
                    var v = n.Values[i];
                    uint r;
                    if (v.Key == "link" || !IsRelation(v.Key) || !TryReference(v.Key, v.Value, out r) || Parts.ContainsKey(r)) continue;
                    if (v.Key == "attN") n.Values[i] = new KeyValuePair<string, string>(v.Key, EmptyNode(v.Value));
                    else n.Values.RemoveAt(i);
                }
            }
        }

        /// <summary>"bottom,tank_123_0|-1|0" becomes "bottom,Null_0_0|-1|0": the node stays, its occupant goes.</summary>
        static string EmptyNode(string attN)
        {
            var comma = attN.IndexOf(',');
            var us = attN.IndexOf('_', comma);
            var end = us + 1;
            while (end < attN.Length && attN[end] >= '0' && attN[end] <= '9') end++;
            return attN.Substring(0, comma + 1) + "Null_0" + attN.Substring(end);
        }
    }
}
