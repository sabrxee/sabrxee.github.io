using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;
using Lidgren.Network;
using LmpCommon.Message;
using LmpCommon.Message.Client;
using LmpCommon.Message.Data;
using LmpCommon.Message.Data.Handshake;
using OrbitalCoop.Core;

/// <summary>Starts the real server with the real ServerHost, joins it with headless players over a bad connection, and lets them build together.</summary>
static class NetTest
{
    static readonly Stopwatch Clock = Stopwatch.StartNew();
    static double Now { get { return Clock.Elapsed.TotalSeconds; } }
    static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }

    /// <summary>A bad internet connection: drops and delays packets between one player and the server.</summary>
    sealed class BadLine
    {
        readonly Socket _near = Udp(), _far = Udp(); readonly Random _r = new Random(7); EndPoint _player; readonly IPEndPoint _server; readonly double _loss;
        public int Port { get { return ((IPEndPoint)_near.LocalEndPoint).Port; } } public int Dropped, Passed;
        static Socket Udp() { var s = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp); s.Bind(new IPEndPoint(IPAddress.Loopback, 0)); return s; }
        public BadLine(int server, double loss)
        {
            _server = new IPEndPoint(IPAddress.Loopback, server); _loss = loss;
            new Thread(() => Pump(_near, (d, from) => { _player = from; Later(() => _far.SendTo(d, _server)); })) { IsBackground = true }.Start();
            new Thread(() => Pump(_far, (d, from) => Later(() => _near.SendTo(d, _player)))) { IsBackground = true }.Start();
        }
        void Pump(Socket s, Action<byte[], EndPoint> got) { var b = new byte[65536]; while (true) { EndPoint from = new IPEndPoint(IPAddress.Any, 0); int n; try { n = s.ReceiveFrom(b, ref from); } catch (SocketException) { continue; } got(b.AsSpan(0, n).ToArray(), from); } }
        void Later(Action a) { double lag; lock (_r) { if (_r.NextDouble() < _loss) { Dropped++; return; } Passed++; lag = 20 + _r.NextDouble() * 130; } Task.Delay((int)lag).ContinueWith(_ => a()); }
    }

    sealed class Pc
    {
        public string Name, Closed; public FakeEditor Ed; public Session S; public SessionInfo Seen; public Wire Wire; public bool In; public byte[] Blob;
        readonly NetClient _c; readonly ClientMessageFactory _out = new ClientMessageFactory(); readonly ServerMessageFactory _in = new ServerMessageFactory();
        public Pc(string name, int port, string password, int seed)
        {
            Name = name; Ed = new FakeEditor(name, seed); Wire = new Wire(Mod, (ulong)name.GetHashCode());
            _c = new NetClient(new NetPeerConfiguration("LMP") { UseMessageRecycling = true, SuppressUnreliableUnorderedAcks = true, ConnectionTimeout = 15, PingInterval = 2 }); _c.Start();
            var hail = _c.CreateMessage(); hail.Write(password); _c.Connect(new IPEndPoint(IPAddress.Loopback, port), hail);
        }
        // Sends exactly the way the real client's network thread does.
        void Put(LmpCommon.Message.Interface.IMessageBase m) { m.Data.SentTime = DateTime.UtcNow.Ticks; var o = _c.CreateMessage(m.GetMessageSize()); m.Serialize(o); _c.SendMessage(o, m.NetDeliveryMethod, m.Channel); m.Recycle(); }
        void Mod(byte[] b) { var d = _out.CreateNewMessageData<ModMsgData>(); d.ModName = "OrbitalCoop"; d.Relay = true; d.Reliable = true; d.Data = b; d.NumBytes = b.Length; Put(_out.CreateNew<ModCliMsg>(d)); }
        public void Tick()
        {
            while (_c.ReadMessage(out var m))
            {
                if (m.MessageType == NetIncomingMessageType.StatusChanged)
                {
                    var st = (NetConnectionStatus)m.ReadByte();
                    if (st == NetConnectionStatus.Connected) { var h = _out.CreateNewMessageData<HandshakeRequestMsgData>(); h.PlayerName = Name; h.UniqueIdentifier = "id-" + Name; h.KspVersion = "1.12.5"; Put(_out.CreateNew<HandshakeCliMsg>(h)); }
                    if (st == NetConnectionStatus.Disconnected) { Closed = m.ReadString(); In = false; }
                }
                else if (m.MessageType == NetIncomingMessageType.Data)
                {
                    var data = _in.Deserialize(m, DateTime.UtcNow.Ticks).Data;
                    if (data is HandshakeReplyMsgData r) In = r.Response == LmpCommon.Enums.HandshakeReply.HandshookSuccessfully;
                    if (data is ModMsgData d && d.ModName == "OrbitalCoop") Wire.Receive(d.Data.Take(d.NumBytes).ToArray(), Now, On);
                }
                _c.Recycle(m);
            }
            Ed.Step(); if (S != null) S.Tick(Now); _c.FlushSendQueue();
        }
        void On(Msg t, BinaryReader r) { if (t == (Msg)99) { Blob = r.ReadBytes(r.ReadInt32()); return; } if (t == Msg.Announce) Seen = Session.ReadAnnounce(r, Now); else if (S != null) S.Handle(t, r, Now); }
        public void Quit() { _c.Shutdown("bye"); }
    }

    static void Run(List<Pc> l, double secs, Func<bool> until = null, Action act = null) { for (var end = Now + secs; Now < end && (until == null || !until());) { if (act != null) act(); foreach (var p in l) p.Tick(); Thread.Sleep(10); } }

    static int Main(string[] a)
    {
        var world = Path.Combine(a[1], "world " + Guid.NewGuid().ToString("N").Substring(0, 6)); // a space in the path, like C:\Program Files
        var host = new ServerHost(a[0], world);
        try
        {
            Invite inv; Check(Invite.TryParse(" 203.0.113.5:8801#AB2 ", out inv) && inv.Port == 8801 && inv.Password == "AB2" && inv.Host == "203.0.113.5", "invite");
            Check(Invite.TryParse("my.pc.net", out inv) && inv.Port == 8800 && !Invite.TryParse("a:99999", out inv) && !Invite.TryParse("", out inv) && Invite.TryParse("[fe80::1]:77", out inv) && inv.Host == "fe80::1" && inv.Port == 77, "invite forms");
            var pw = Invite.NewPassword(); var t0 = Now;
            host.Start("Host", pw, "Sandbox", false);
            while (host.State == ServerHost.Phase.Starting) { host.Poll(); Thread.Sleep(50); }
            Check(host.State == ServerHost.Phase.Running, "server: " + host.Error);
            Console.WriteLine("pass  server up in " + (Now - t0).ToString("0.0") + " s on port " + host.Port + ", LAN " + host.LanIp);

            var line = new BadLine(host.Port, 0.05);
            var wrong = new Pc("Wrong", host.Port, "nope", 1); Run(new List<Pc> { wrong }, 8, () => wrong.Closed != null); Check(wrong.Closed == "Invalid password", "wrong password got: " + wrong.Closed); Console.WriteLine("pass  wrong password refused");

            var l = new List<Pc> { new Pc("Host", host.Port, pw, 1), new Pc("Friend", line.Port, pw, 2) }; if (a.Length > 2) l.Add(new Pc("Third", Environment.GetEnvironmentVariable("SIZES") != null ? host.Port : new BadLine(host.Port, 0.05).Port, pw, 3));
            Run(l, 15, () => l.All(p => p.In)); Check(l.All(p => p.In), "join failed: " + string.Join(",", l.Select(p => p.Closed)));

            if (Environment.GetEnvironmentVariable("SIZES") != null)
                foreach (var size in new[] { 1000, 11000, 13000, 40000, 100000, 400000 })
                {
                    var d = new byte[size]; new Random(size).NextBytes(d); foreach (var p in l) p.Blob = null; t0 = Now; var at = new double[3];
                    l[0].Wire.Send((Msg)99, w => { w.Write(size); w.Write(d); });
                    Run(l, 12, () => { for (var i = 1; i < 3; i++) if (at[i] == 0 && l[i].Blob != null) at[i] = Now - t0; return at[1] > 0 && at[2] > 0; });
                    Console.WriteLine("size " + size + ": clean " + at[2].ToString("0.0") + " s, bad line " + at[1].ToString("0.0") + " s");
                }
            foreach (var p in l) p.Blob = null; var blob = new byte[400000]; new Random(4).NextBytes(blob); t0 = Now;
            l[0].Wire.Send((Msg)99, w => { w.Write(blob.Length); w.Write(blob); });
            Run(l, 60, () => l[1].Blob != null); Check(l[1].Blob != null && l[1].Blob.SequenceEqual(blob), "400 KB did not arrive whole");
            Console.WriteLine("pass  400 KB arrived whole over the bad line in " + (Now - t0).ToString("0.0") + " s");

            l[0].Ed.Root = l[0].Ed.New("pod"); l[0].Ed.Root.Place(); l[0].S = Session.Share("Host", "v1", l[0].Ed, l[0].Wire, Now, 11);
            Run(l, 10, () => l.Skip(1).All(p => p.Seen != null)); Check(l.Skip(1).All(p => p.Seen != null), "share not seen");
            foreach (var g in l.Skip(1)) { g.Ed.Root = g.Ed.New("junk"); g.S = Session.Join(g.Seen, g.Name, "v1", g.Ed, g.Wire, Now, 50 + g.Name.Length); }
            Run(l, 15, () => l.All(p => p.S.State == Session.Phase.Live)); Check(l.All(p => p.S.State == Session.Phase.Live), "session not live");
            var r = new Random(3); var acts = 0; Run(l, 40, null, () => { foreach (var p in l) if (r.Next(25) == 0 && !p.S.Loading) { p.Ed.RandomAction(p.S); acts++; } });
            foreach (var p in l) p.Ed.Hand = p.Ed.Menu = null;
            Run(l, 25, () => false);
            foreach (var p in l) { Check(p.S.State == Session.Phase.Live && p.S.Settled, p.Name + " not settled " + p.S.EndReason); Check(p.S.Canon.Hash() == l[0].S.Canon.Hash(), p.Name + " diverged"); Check(p.Ed.All.Count == l[0].Ed.All.Count, "editor differs"); }
            Console.WriteLine("pass  " + l.Count + " players, " + acts + " actions, " + l[0].S.Rev + " edits agreed, " + l[0].S.Canon.Order.Count + " parts, everyone has the same rocket; " + line.Dropped + " of " + (line.Dropped + line.Passed) + " packets lost on the friend's line");
            foreach (var p in l) p.Quit();
            var proc = Process.GetProcessesByName("Server").Length; host.Stop(); t0 = Now; while (Process.GetProcessesByName("Server").Length >= proc && Now - t0 < 14) Thread.Sleep(50);
            Check(Now - t0 < 10, "server did not stop"); Console.WriteLine("pass  server stopped in " + (Now - t0).ToString("0.0") + " s");
            // Stop and host again at once, twice: only ever one server on the world.
            host.Start("Host", pw, "Sandbox", false); while (host.State == ServerHost.Phase.Starting) { host.Poll(); Thread.Sleep(50); }
            host.Stop(); host.Start("Host", pw, "Sandbox", false); var most = 0; while (host.State == ServerHost.Phase.Starting) { host.Poll(); most = Math.Max(most, Process.GetProcessesByName("Server").Length); Thread.Sleep(20); }
            Check(host.State == ServerHost.Phase.Running && most <= proc, "restart: " + host.Error + " servers " + most); host.Stop(); Console.WriteLine("pass  stop and host again at once");
            var w2 = host.WorldExists; host.ArchiveWorld(); Check(w2 && !host.WorldExists && Directory.GetDirectories(a[1], Path.GetFileName(world) + " *").Length == 1, "archive"); Console.WriteLine("pass  old world set aside");
            return 0;
        }
        catch (Exception e) { Console.WriteLine("FAIL  " + e); host.Stop(); Thread.Sleep(3000); return 1; }
    }
}
