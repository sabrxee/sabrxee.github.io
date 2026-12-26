using System;
using System.Collections.Generic;
using System.Linq;

namespace OrbitalCoop.Core
{
    /// <summary>
    /// The one true copy of a shared craft. Lives with the player who shared it, and decides every edit in order,
    /// so two people grabbing the same thing always ends with exactly one winner.
    /// </summary>
    public sealed class Authority
    {
        public sealed class Result { public Verdict Verdict; public string Reason = ""; public CraftOp Op = new CraftOp(); }

        /// <summary>For each part: the last time each player did this to it. Kept after deletion, since an undo can bring a part back.</summary>
        sealed class History
        {
            const string UndoMark = "\u0001";
            readonly Dictionary<uint, Dictionary<string, int>> _at = new Dictionary<uint, Dictionary<string, int>>();

            public void Mark(uint id, string by, bool undo, int rev)
            {
                Dictionary<string, int> d;
                if (!_at.TryGetValue(id, out d)) _at[id] = d = new Dictionary<string, int>();
                d[undo ? by + UndoMark : by] = rev;
            }

            /// <summary>Who did this after the author last saw the part, or null. The author's own edits do not count, except
            /// an undo, which only reaches their editor with the next reload.</summary>
            public string Since(uint id, string author, bool authorUndoing, int baseRev)
            {
                Dictionary<string, int> d;
                if (!_at.TryGetValue(id, out d)) return null;
                foreach (var kv in d)
                    if (kv.Value > baseRev && kv.Key != author && !(authorUndoing && kv.Key == author + UndoMark)) return kv.Key.Replace(UndoMark, "'s undo");
                return null;
            }
        }

        public Craft Canon { get; private set; }
        public int Rev { get; private set; }
        public readonly Dictionary<uint, string> Locks = new Dictionary<uint, string>();
        readonly History _edited = new History();   // last real edit of each part
        readonly History _added = new History();    // when each part arrived where it is
        readonly History _moved = new History();    // when each part last changed place

        public Authority(Craft start) { Canon = start.Clone(); Canon.Sanitize(); }

        readonly Dictionary<string, int> _refused = new Dictionary<string, int>();

        /// <param name="epoch">How many times the author's editor has loaded the shared craft. An edit made on top of a
        /// refused one describes a rocket that never existed, so it is refused too until that editor has reloaded.</param>
        public Result Decide(string author, int baseRev, int epoch, bool undo, CraftOp op)
        {
            int bad;
            if (!undo && _refused.TryGetValue(author, out bad) && epoch <= bad) return new Result { Verdict = Verdict.Rejected };
            var res = new Result { Op = op };
            string why = Conflict(author, undo, baseRev, op);
            Craft next = null;
            if (why == null)
            {
                next = Canon.Clone();
                op.ApplyTo(next);
                why = Check(next, op);
            }
            if (why != null)
            {
                if (!undo) _refused[author] = epoch;
                return new Result { Verdict = Verdict.Rejected, Reason = why };
            }

            Canon = next;
            Rev++;
            foreach (var n in op.Added)
            {
                uint id; Craft.TryPartId(n.Get("part"), out id);
                _added.Mark(id, author, undo, Rev); _edited.Mark(id, author, undo, Rev);
            }
            foreach (var kv in op.Changed)
            {
                if (kv.Value.IsHard) _edited.Mark(kv.Key, author, undo, Rev);
                if (kv.Value.Moves) _moved.Mark(kv.Key, author, undo, Rev);
                uint child;                              // moving a branch shows up as a new link on its new parent
                foreach (var r in kv.Value.AddRel)
                    if (r.Key == "link" && Craft.TryReference("link", r.Value, out child)) { _added.Mark(child, author, undo, Rev); _edited.Mark(child, author, undo, Rev); }
            }
            foreach (var id in op.Removed) Locks.Remove(id);
            return res;
        }

        string Conflict(string author, bool undo, int baseRev, CraftOp op)
        {
            string who;
            foreach (var id in op.Removed)
            {
                if (!Canon.Parts.ContainsKey(id)) continue;
                if (LockedByOther(id, author)) return Locks[id] + " is using that part";
                if ((who = _edited.Since(id, author, undo, baseRev)) != null) return who + " changed that part first";
                foreach (var c in Canon.Children(id))
                    if ((who = _added.Since(c, author, undo, baseRev)) != null) return who + " just attached something there";
            }
            foreach (var kv in op.Changed)
            {
                var id = kv.Key; var p = kv.Value;
                if (!Canon.Parts.ContainsKey(id))
                {
                    if (p.IsHard || p.AddRel.Count > 0) return "That part was deleted";
                    continue;
                }
                if ((p.IsHard || p.AddRel.Any(r => r.Key != "sym")) && LockedByOther(id, author)) return Locks[id] + " is using that part";
                if (p.AddRel.Any(r => r.Key == "link") && (who = _moved.Since(id, author, undo, baseRev) ?? _added.Since(id, author, undo, baseRev)) != null) return who + " just moved that part";
                if (!p.IsHard) continue;
                if ((who = _edited.Since(id, author, undo, baseRev)) != null) return who + " changed that part first";
                if (!p.Moves) continue;
                foreach (var c in Canon.Children(id))
                    if ((who = _added.Since(c, author, undo, baseRev)) != null) return who + " just attached something there";
            }
            foreach (var n in op.Added)
            {
                uint id;
                if (!Craft.TryPartId(n.Get("part"), out id)) return "That part could not be read";
                if (Canon.Parts.ContainsKey(id)) return "That part already exists";
            }
            return null;
        }

        static string Check(Craft next, CraftOp op)
        {
            if (next.Order.Count == 0) return "A shared craft needs at least one part";
            var look = new List<CraftNode>();
            foreach (var n in op.Added)
            {
                uint id; Craft.TryPartId(n.Get("part"), out id);
                CraftNode placed;
                if (!next.Parts.TryGetValue(id, out placed)) return "The part you attached to is gone";
                look.Add(placed);
            }
            foreach (var id in op.Changed.Keys) { CraftNode n; if (next.Parts.TryGetValue(id, out n)) look.Add(n); }
            foreach (var n in look)
            {
                var used = new HashSet<string>();
                uint r;
                foreach (var v in n.Values)
                    if (v.Key == "attN" && Craft.TryReference("attN", v.Value, out r) && !used.Add(Craft.NodeName(v.Value))) return "That spot was just taken";
            }
            return null;
        }

        bool LockedByOther(uint id, string who) { string o; return Locks.TryGetValue(id, out o) && o != who; }
        
        public void Forget(string who) { _refused.Remove(who); }

        /// <summary>Replaces the set of parts a player holds. All or nothing. Returns true when the table changed.</summary>
        public bool Hold(string who, ICollection<uint> want)
        {
            var before = Locks.Where(l => l.Value == who).Select(l => l.Key).ToList();
            var ok = !want.Any(id => LockedByOther(id, who));
            var target = ok ? want.Where(Canon.Parts.ContainsKey).ToList() : new List<uint>();
            if (before.Count == target.Count && !before.Except(target).Any()) return false;
            foreach (var id in before) Locks.Remove(id);
            foreach (var id in target) Locks[id] = who;
            return true;
        }
    }
}
