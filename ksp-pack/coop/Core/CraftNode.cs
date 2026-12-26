using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

namespace OrbitalCoop.Core
{
    /// <summary>Minimal reader/writer for KSP's config text. Independent of the game so it can be tested outside it.</summary>
    public sealed class CraftNode
    {
        public string Name;
        public readonly List<KeyValuePair<string, string>> Values = new List<KeyValuePair<string, string>>();
        public readonly List<CraftNode> Nodes = new List<CraftNode>();

        public CraftNode(string name) { Name = name; }

        public string Get(string key)
        {
            foreach (var v in Values) if (v.Key == key) return v.Value;
            return null;
        }

        public void Set(string key, string value)
        {
            for (var i = 0; i < Values.Count; i++)
                if (Values[i].Key == key) { Values[i] = new KeyValuePair<string, string>(key, value); return; }
            Values.Add(new KeyValuePair<string, string>(key, value));
        }

        public CraftNode Clone()
        {
            var c = new CraftNode(Name);
            c.Values.AddRange(Values);
            foreach (var n in Nodes) c.Nodes.Add(n.Clone());
            return c;
        }

        public static CraftNode Parse(string text)
        {
            var root = new CraftNode("");
            var stack = new Stack<CraftNode>();
            stack.Push(root);
            string pending = null;
            using (var r = new StringReader(text))
            {
                string line;
                while ((line = r.ReadLine()) != null)
                {
                    line = line.Trim();
                    if (line.Length == 0) continue;
                    if (line == "{")
                    {
                        if (stack.Count > 64) throw new InvalidDataException("Craft data is nested too deeply");
                        var n = new CraftNode(pending ?? "");
                        pending = null;
                        stack.Peek().Nodes.Add(n);
                        stack.Push(n);
                        continue;
                    }
                    if (line == "}")
                    {
                        if (stack.Count == 1) throw new InvalidDataException("Craft data has an unexpected '}'");
                        stack.Pop();
                        pending = null;
                        continue;
                    }
                    var eq = line.IndexOf('=');
                    if (eq < 0) { pending = line; continue; }
                    stack.Peek().Values.Add(new KeyValuePair<string, string>(line.Substring(0, eq).TrimEnd(), line.Substring(eq + 1).TrimStart()));
                }
            }
            if (stack.Count != 1) throw new InvalidDataException("Craft data is cut short");
            // ConfigNode.ToString() wraps everything in one outer node; files do not. Accept both.
            if (root.Values.Count == 0 && root.Nodes.Count == 1 && root.Nodes[0].Name != "PART") return root.Nodes[0];
            return root;
        }

        public void Write(StringBuilder sb, int depth, bool wrap)
        {
            var d = wrap ? depth + 1 : depth;
            if (wrap)
            {
                sb.Append('\t', depth).Append(Name).Append("\r\n");
                sb.Append('\t', depth).Append("{\r\n");
            }
            foreach (var v in Values) sb.Append('\t', d).Append(v.Key).Append(" = ").Append(v.Value).Append("\r\n");
            foreach (var n in Nodes) n.Write(sb, d, true);
            if (wrap) sb.Append('\t', depth).Append("}\r\n");
        }

        public string ToText(bool wrap) { var sb = new StringBuilder(); Write(sb, 0, wrap); return sb.ToString(); }

        public static bool SameContent(CraftNode a, CraftNode b)
        {
            if (a.Name != b.Name || a.Values.Count != b.Values.Count || a.Nodes.Count != b.Nodes.Count) return false;
            for (var i = 0; i < a.Values.Count; i++)
                if (a.Values[i].Key != b.Values[i].Key || a.Values[i].Value != b.Values[i].Value) return false;
            for (var i = 0; i < a.Nodes.Count; i++) if (!SameContent(a.Nodes[i], b.Nodes[i])) return false;
            return true;
        }
    }
}
