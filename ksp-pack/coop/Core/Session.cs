using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace OrbitalCoop.Core
{
    /// <summary>What the session needs from the game's editor.</summary>
    public interface IEditor
    {
        string Facility { get; }
        /// <summary>No part in hand, no menu open, no button down: safe to read or swap the craft.</summary>
        bool Idle { get; }
        /// <summary>Something may have changed since the last capture.</summary>
        bool Dirty { get; }
        /// <summary>Craft text, or null when there is nothing to read. Parts whose ID is not known get one from newId.</summary>
        string Capture(ICollection<uint> known, Func<uint> newId);
        void BeginLoad(Craft craft);
        /// <summary>null while loading, then true or false.</summary>
        bool? LoadFinished { get; }
        /// <summary>Parts in hand or with an open menu, including what is attached to them.</summary>
        HashSet<uint> Held { get; }
        /// <summary>Parts the player clicked, opened or placed since ClearTouched.</summary>
        HashSet<uint> Touched { get; }
        void ClearTouched();
        void BackupOwnCraft();
        void Notify(string text);
    }

    public sealed class SessionInfo
    {
        public Guid Id; public string Host, CraftName, Facility, Pack; public int Members, PartCount; public double Seen;
    }

    /// <summary>One player's side of a shared build. The player who shares also runs the Authority.</summary>
    public sealed class Session
    {
        public enum Phase { Joining, Live, Ended }
        const double PingEvery = 2, MemberTimeout = 60, HoldTimeout = 20, GapTimeout = 3, JoinTimeout = 45, LoadTimeout = 60;

        public readonly Guid Id;
        public readonly string Me, HostName;
        public bool IsHost { get { return _auth != null; } }
        public Phase State { get; private set; }
        public string EndReason { get; private set; }
        public Dictionary<uint, string> Locks { get; private set; }
        public List<string> Members { get; private set; }
        public int WaitingEdits { get; private set; }
        public Craft Canon { get { return _canon; } }
        public int Rev { get { return _rev; } }
        public bool Loading { get { return _loading; } }
        public bool Settled { get { return State == Phase.Live && _pending.Count == 0 && !_reload && !_loading; } }
        public bool CanUndo { get { return _undo.Count > 0 && _pending.Count == 0 && !_loading && !_reload; } }

        readonly IEditor _ed;
        readonly Wire _wire;
        readonly Random _rng;
        readonly string _pack;
        Authority _auth;

        // my view
        Craft _canon, _baseline, _loadingCanon;
        int _rev, _loadedRev, _epoch;
        long _seq;
        readonly long _nonce = DateTime.UtcNow.Ticks;   // tells a repeated join request from a genuine rejoin
        bool _reload, _loading;
        double _now, _loadStart, _lastPing = -99, _lastHeard, _gapSince = -1, _began, _lastResync = -99;
        readonly HashSet<uint> _mine = new HashSet<uint>();
        readonly Dictionary<long, Sent> _pending = new Dictionary<long, Sent>();
        readonly SortedDictionary<int, Applied> _early = new SortedDictionary<int, Applied>();
        readonly List<Sent> _undo = new List<Sent>();
        HashSet<uint> _heldSent = new HashSet<uint>();
        long _holdSeq; int _lockVersion = -1;
        sealed class Sent { public CraftOp Inverse; public int Rev; public bool IsUndo; }
        struct Edit { public int BaseRev, Epoch; public bool Undo; public CraftOp Op; }
        sealed class Applied { public int Rev; public string By; public long Seq; public Verdict Verdict; public string Reason; public ulong Hash; public CraftOp Op; }

        // authority side
        sealed class Member { public double Seen; public long NextSeq = 1, HoldSeq, Nonce; public readonly SortedDictionary<long, Edit> Queue = new SortedDictionary<long, Edit>(); }
        readonly Dictionary<string, Member> _members = new Dictionary<string, Member>();
        int _tableVersion;

        Session(Guid id, string me, string host, string pack, IEditor ed, Wire wire, double now, int seed)
        {
            Id = id; Me = me; HostName = host; _pack = pack; _ed = ed; _wire = wire; _rng = new Random(seed);
            Locks = new Dictionary<uint, string>(); Members = new List<string> { host }; _lastHeard = _began = _now = now; EndReason = "";
        }

        public static Session Share(string me, string pack, IEditor ed, Wire wire, double now, int seed)
        {
            var s = new Session(Guid.NewGuid(), me, me, pack, ed, wire, now, seed);
            var text = ed.Capture(new HashSet<uint>(), s.NewId);
            if (text == null) return null;
            s._baseline = Craft.Parse(text);
            ed.ClearTouched();
            s._auth = new Authority(s._baseline);
            s._canon = s._auth.Canon.Clone();
            s._members[me] = new Member { Seen = now };
            s.State = Phase.Live;
            s.Announce();
            return s;
        }

        public static Session Join(SessionInfo info, string me, string pack, IEditor ed, Wire wire, double now, int seed)
        {
            var s = new Session(info.Id, me, info.Host, pack, ed, wire, now, seed) { State = Phase.Joining };
            s.SendJoin();
            return s;
        }

        uint NewId()
        {
            while (true)
            {
                var id = 1000000000u + (uint)(_rng.NextDouble() * 3000000000d);
                if ((_canon == null || !_canon.Parts.ContainsKey(id)) && _mine.Add(id)) return id;
            }
        }

        // ---------------------------------------------------------------- every frame

        public void Tick(double now)
        {
            if (State == Phase.Ended) return;
            // Loading a huge craft can freeze this game for a while. That is my silence, not theirs.
            var froze = now - _now; if (froze > 1.5) { _lastHeard += froze; foreach (var m in _members.Values) m.Seen += froze; }
            _now = now;
            if (IsHost) TickAuthority(now);
            else if (now - _lastHeard > MemberTimeout) { Finish("Lost contact with " + HostName + ". You keep the craft as it is."); return; }

            if (State == Phase.Joining)
            {
                if (_canon == null)
                {
                    if (now - _began > JoinTimeout) { Finish(HostName + " did not answer"); return; }
                    if (now - _lastPing > PingEvery * 2) { _lastPing = now; SendJoin(); }
                    return;
                }
            }
            SendHolds(now);

            if (_loading) { FinishLoad(now); return; }
            if (_early.Count > 0) { if (_gapSince < 0) _gapSince = now; else if (now - _gapSince > GapTimeout) Resync(now); }
            else _gapSince = -1;

            if (!_ed.Idle) return;
            if (State == Phase.Live && _ed.Dirty) SendLocalEdits();
            if (_reload && _pending.Count == 0) StartLoad(now);
        }

        void SendLocalEdits()
        {
            var known = new HashSet<uint>(_baseline.Order); known.UnionWith(_mine);
            var text = _ed.Capture(known, NewId);
            if (text == null) return;
            var current = Craft.Parse(text);
            if (_baseline.Order.Count >= 3 && !current.Order.Any(_baseline.Parts.ContainsKey))
            {
                // Opened another craft, or pressed New: never let that wipe the friend's rocket.
                Leave(); Finish("You opened a different craft, so you left the shared build. Your friend keeps theirs."); return;
            }
            var touched = new HashSet<uint>(_ed.Touched);
            _ed.ClearTouched();
            var op = CraftOp.Diff(_baseline, current);
            var before = _baseline;
            _baseline = current;
            op.DropNoise(touched);
            if (op.IsEmpty) return;
            var inverse = CraftOp.Diff(current, before);
            inverse.DropNoise(touched);
            Submit(op, new Sent { Inverse = inverse }, _loadedRev);
        }

        void Submit(CraftOp op, Sent sent, int baseRev)
        {
            var seq = ++_seq;
            _pending[seq] = sent;
            if (IsHost) Enqueue(Me, seq, new Edit { BaseRev = baseRev, Epoch = _epoch, Undo = sent.IsUndo, Op = op }, _now);
            else _wire.Send(Msg.Edit, w => { Head(w); w.Write(seq); w.Write(baseRev); w.Write(_epoch); w.Write(sent.IsUndo); op.Write(w); });
        }

        /// <summary>Takes back my own last edit without touching anyone else's work.</summary>
        public void Undo()
        {
            if (State != Phase.Live || !CanUndo) return;
            var last = _undo[_undo.Count - 1];
            _undo.RemoveAt(_undo.Count - 1);
            Submit(last.Inverse, new Sent { IsUndo = true }, last.Rev);
        }

        void StartLoad(double now)
        {
            _reload = false;
            _loading = true;
            _loadStart = now;
            _loadingCanon = _canon.Clone();
            _loadedRev = _rev;
            _epoch++;
            _ed.BeginLoad(_loadingCanon);
        }

        void FinishLoad(double now)
        {
            var done = _ed.LoadFinished;
            if (done == null && now - _loadStart < LoadTimeout) return;
            _loading = false;
            if (done != true) { Finish("The shared craft could not be loaded. Check that you both have the same mods."); return; }
            var text = _ed.Capture(new HashSet<uint>(_loadingCanon.Order), NewId);
            var loaded = text == null ? null : Craft.Parse(text);
            if (loaded == null || loaded.Order.Count != _loadingCanon.Order.Count || loaded.Order.Any(id => !_loadingCanon.Parts.ContainsKey(id)))
            {
                Finish("The shared craft loaded with parts missing. Check that you both have the same mods.");
                return;
            }
            _baseline = loaded;
            _ed.ClearTouched();
            WaitingEdits = 0;
            State = Phase.Live;
        }

        void SendHolds(double now)
        {
            var held = new HashSet<uint>(_ed.Held.Where(_canon.Parts.ContainsKey));
            var changed = !held.SetEquals(_heldSent);
            if (!changed && now - _lastPing < PingEvery) return;
            _lastPing = now;
            _heldSent = held;
            var seq = ++_holdSeq;
            if (IsHost) { if (_auth.Hold(Me, held)) SendLocks(); return; }
            _wire.Send(Msg.Hold, w => { Head(w); w.Write(seq); Ids(w, held); });
        }

        /// <summary>Who stops me from picking up this part, or null. Counts everything attached below it.</summary>
        public string BlockedBy(uint id)
        {
            if (_canon == null || Locks.Count == 0) return null;
            foreach (var x in _canon.Subtree(id)) { string who; if (Locks.TryGetValue(x, out who) && who != Me) return who; }
            return null;
        }

        void Resync(double now)
        {
            if (now - _lastResync < GapTimeout) return;
            _lastResync = now; _gapSince = -1;
            _wire.Send(Msg.Resync, Head);
        }

        public void Leave()
        {
            if (State == Phase.Ended) return;
            _wire.Send(IsHost ? Msg.End : Msg.Leave, Head);
            Finish("");
        }

        void Finish(string reason) { State = Phase.Ended; EndReason = reason; Locks = new Dictionary<uint, string>(); }

        // ---------------------------------------------------------------- messages

        void Head(BinaryWriter w) { w.Write(Id.ToByteArray()); w.Write(Me); }
        void SendJoin() { _wire.Send(Msg.Join, w => { Head(w); w.Write(_pack); w.Write(_ed.Facility); w.Write(_nonce); }); }
        static void Ids(BinaryWriter w, ICollection<uint> ids) { w.Write(ids.Count); foreach (var i in ids) w.Write(i); }
        static List<uint> Ids(BinaryReader r)
        {
            var n = r.ReadInt32();
            if (n < 0 || n > 100000) throw new InvalidDataException("Bad part list");
            var l = new List<uint>(n); for (var i = 0; i < n; i++) l.Add(r.ReadUInt32());
            return l;
        }

        /// <summary>Reads an Announce. Every client listens for these to list the builds it can join.</summary>
        public static SessionInfo ReadAnnounce(BinaryReader r, double now)
        {
            var i = new SessionInfo { Id = new Guid(r.ReadBytes(16)), Host = r.ReadString(), CraftName = r.ReadString(), Facility = r.ReadString(), Pack = r.ReadString(), Seen = now };
            i.Members = r.ReadInt32(); i.PartCount = r.ReadInt32();
            return i;
        }

        public void Handle(Msg type, BinaryReader r, double now)
        {
            if (State == Phase.Ended || type == Msg.Announce) return;
            if (new Guid(r.ReadBytes(16)) != Id) return;
            var from = r.ReadString();
            if (from == Me) return;
            if (IsHost) HandleAsHost(type, from, r, now);
            else if (from == HostName) { _lastHeard = now; HandleAsGuest(type, r, now); }
        }

        void HandleAsGuest(Msg type, BinaryReader r, double now)
        {
            switch (type)
            {
                case Msg.Deny: if (r.ReadString() == Me) Finish(r.ReadString()); break;
                case Msg.End: Finish(HostName + " stopped sharing. You keep a copy of the craft."); break;
                case Msg.Snapshot:
                    if (r.ReadString() != Me) return;
                    var rev = r.ReadInt32(); var text = r.ReadString(); var lastSeq = r.ReadInt64(); var table = r.ReadInt32();
                    if (_canon != null && rev < _rev) return;
                    if (_canon == null) { _ed.BackupOwnCraft(); _lockVersion = Math.Max(_lockVersion, table); }   // older tables do not list me yet
                    _canon = Craft.Parse(text); _rev = rev; _reload = true;
                    foreach (var s in _pending.Keys.Where(k => k <= lastSeq).ToList()) _pending.Remove(s);
                    foreach (var k in _early.Keys.Where(k => k <= rev).ToList()) _early.Remove(k);
                    DrainEarly(now);
                    break;
                case Msg.Locks:
                    var v = r.ReadInt32();
                    if (v <= _lockVersion) return;
                    _lockVersion = v;
                    var members = new List<string>(); for (int i = 0, n = Math.Min(r.ReadInt32(), 64); i < n; i++) members.Add(r.ReadString());
                    var t = new Dictionary<uint, string>(); for (int i = 0, n = r.ReadInt32(); i < n; i++) { var id = r.ReadUInt32(); t[id] = r.ReadString(); }
                    Members = members; Locks = t;
                    if (State == Phase.Live && !members.Contains(Me)) Finish("The shared build dropped you. Join again to continue.");
                    break;
                case Msg.Applied:
                    var a = new Applied { Rev = r.ReadInt32(), By = r.ReadString(), Seq = r.ReadInt64(), Verdict = (Verdict)r.ReadByte(), Reason = r.ReadString(), Hash = r.ReadUInt64(), Op = CraftOp.Read(r) };
                    if (_canon == null) return;     // the snapshot will include it
                    OnApplied(a, now);
                    break;
            }
        }

        void OnApplied(Applied a, double now)
        {
            if (a.Verdict == Verdict.Rejected)
            {
                Sent s;
                if (a.By != Me || !_pending.TryGetValue(a.Seq, out s)) return;
                _pending.Remove(a.Seq);
                if (s.IsUndo) _undo.Clear();        // older steps build on the one that could not be undone
                _reload = true;                     // put my editor back to what everyone agrees on
                if (a.Reason != "") _ed.Notify(a.Reason + (s.IsUndo ? ". Nothing was undone." : ". Your last change was put back."));
                return;
            }
            if (a.Rev <= _rev) return;
            _early[a.Rev] = a;
            DrainEarly(now);
        }

        void DrainEarly(double now)
        {
            Applied a;
            while (_early.TryGetValue(_rev + 1, out a))
            {
                _early.Remove(a.Rev);
                if (IsHost) _canon = _auth.Canon.Clone(); else a.Op.ApplyTo(_canon);
                _rev = a.Rev;
                if (!IsHost && _canon.Hash() != a.Hash) { Resync(now); return; }
                if (a.By != Me) { _reload = true; WaitingEdits++; continue; }
                Sent s;
                if (!_pending.TryGetValue(a.Seq, out s)) continue;
                _pending.Remove(a.Seq);
                if (s.IsUndo) { _reload = true; continue; }
                s.Rev = a.Rev;
                _undo.Add(s);
                if (_undo.Count > 50) _undo.RemoveAt(0);
                if (!_reload && !_loading) _loadedRev = _rev;
            }
        }

        // ---------------------------------------------------------------- authority

        void Announce()
        {
            _wire.Send(Msg.Announce, w =>
            {
                Head(w); w.Write(_canon.Header.Get("ship") ?? "Untitled"); w.Write(_ed.Facility); w.Write(_pack);
                w.Write(_members.Count); w.Write(_canon.Order.Count);
            });
        }

        void SendLocks()
        {
            _tableVersion++;
            Members = _members.Keys.ToList();
            Locks = new Dictionary<uint, string>(_auth.Locks);
            _wire.Send(Msg.Locks, w =>
            {
                Head(w); w.Write(_tableVersion);
                w.Write(_members.Count); foreach (var m in _members.Keys) w.Write(m);
                w.Write(Locks.Count); foreach (var l in Locks) { w.Write(l.Key); w.Write(l.Value); }
            });
        }

        double _lastAnnounce = -99;
        void TickAuthority(double now)
        {
            _members[Me].Seen = now;
            foreach (var m in _members.Where(m => now - m.Value.Seen > MemberTimeout).Select(m => m.Key).ToList()) Drop(m, " lost connection");
            foreach (var m in _members) if (now - m.Value.Seen > HoldTimeout && _auth.Hold(m.Key, new uint[0])) SendLocks();     // do not keep parts blocked for someone who went quiet
            if (now - _lastAnnounce < PingEvery) return;
            _lastAnnounce = now;
            Announce();
            SendLocks();                            // doubles as the heartbeat guests rely on
        }

        void Drop(string who, string how)
        {
            if (!_members.Remove(who)) return;
            _auth.Hold(who, new uint[0]);
            _ed.Notify(who + how);
            SendLocks();
        }

        void SendSnapshot(string to)
        {
            var last = _members[to].NextSeq - 1;
            _wire.Send(Msg.Snapshot, w => { Head(w); w.Write(to); w.Write(_auth.Rev); w.Write(_auth.Canon.ToText()); w.Write(last); w.Write(_tableVersion); });
        }

        void HandleAsHost(Msg type, string from, BinaryReader r, double now)
        {
            if (type == Msg.Join)
            {
                string pack = r.ReadString(), facility = r.ReadString(), no = null;
                var nonce = r.ReadInt64();
                Member known;
                if (_members.TryGetValue(from, out known) && known.Nonce == nonce) { known.Seen = now; SendSnapshot(from); return; }
                if (pack != _pack) no = "You and " + Me + " have different versions of the mod pack. Both run the installer again, then retry.";
                else if (facility != _ed.Facility) no = Me + " is building in the " + _ed.Facility + ". Go there first.";
                if (no != null) { _wire.Send(Msg.Deny, w => { Head(w); w.Write(from); w.Write(no); }); return; }
                if (!_members.ContainsKey(from)) _ed.Notify(from + " joined the build");
                _members[from] = new Member { Seen = now, Nonce = nonce };
                _auth.Hold(from, new uint[0]);
                _auth.Forget(from);
                SendSnapshot(from);
                SendLocks();
                return;
            }
            Member m;
            if (!_members.TryGetValue(from, out m)) return;
            m.Seen = now;
            switch (type)
            {
                case Msg.Leave: Drop(from, " left the build"); break;
                case Msg.Resync: SendSnapshot(from); break;
                case Msg.Hold:
                    var seq = r.ReadInt64(); var ids = Ids(r);
                    if (seq <= m.HoldSeq) return;
                    m.HoldSeq = seq;
                    if (_auth.Hold(from, ids)) SendLocks();
                    break;
                case Msg.Edit:
                    var s = r.ReadInt64();
                    Enqueue(from, s, new Edit { BaseRev = r.ReadInt32(), Epoch = r.ReadInt32(), Undo = r.ReadBoolean(), Op = CraftOp.Read(r) }, now);
                    break;
            }
        }

        void Enqueue(string author, long seq, Edit edit, double now)
        {
            var m = _members[author];
            if (seq < m.NextSeq || m.Queue.Count > 1000) return;
            m.Queue[seq] = edit;
            Edit next;
            while (m.Queue.TryGetValue(m.NextSeq, out next))
            {
                m.Queue.Remove(m.NextSeq);
                var res = _auth.Decide(author, next.BaseRev, next.Epoch, next.Undo, next.Op);
                var a = new Applied { Rev = _auth.Rev, By = author, Seq = m.NextSeq++, Verdict = res.Verdict, Reason = res.Reason, Op = res.Op, Hash = _auth.Canon.Hash() };
                _wire.Send(Msg.Applied, w => { Head(w); w.Write(a.Rev); w.Write(a.By); w.Write(a.Seq); w.Write((byte)a.Verdict); w.Write(a.Reason); w.Write(a.Hash); a.Op.Write(w); });
                OnApplied(a, now);
            }
        }
    }
}
