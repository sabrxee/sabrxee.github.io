using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;

namespace OrbitalCoop.Core
{
    public enum Msg : byte { Announce = 1, Join, Deny, Snapshot, Leave, End, Edit, Applied, Hold, Locks, Resync }
    public enum Verdict : byte { Applied, Rejected }

    public delegate void MessageHandler(Msg type, BinaryReader body);

    /// <summary>
    /// Packs messages for a channel that only moves small blobs and may reorder them.
    /// Compresses, splits, reassembles, and refuses anything malformed or absurdly large.
    /// </summary>
    public sealed class Wire
    {
        const byte Magic0 = (byte)'O', Magic1 = (byte)'C', Version = 1;
        const int Chunk = 12 * 1024, MaxChunks = 1024, MaxInflated = 64 * 1024 * 1024, Header = 3 + 8 + 4 + 2 + 2;

        readonly Action<byte[]> _send;
        readonly ulong _me;
        uint _next;
        readonly Dictionary<string, Partial> _partials = new Dictionary<string, Partial>();
        sealed class Partial { public byte[][] Pieces; public int Got; public double Heard; }

        public Wire(Action<byte[]> send, ulong me) { _send = send; _me = me; }

        public void Send(Msg type, Action<BinaryWriter> body)
        {
            byte[] packed;
            using (var ms = new MemoryStream())
            {
                using (var z = new DeflateStream(ms, CompressionMode.Compress, true))
                using (var w = new BinaryWriter(z, Encoding.UTF8)) { w.Write((byte)type); body(w); }
                packed = ms.ToArray();
            }
            var count = Math.Max(1, (packed.Length + Chunk - 1) / Chunk);
            if (count > MaxChunks) throw new InvalidOperationException("This craft is too large to share");
            var id = _next++;
            for (var i = 0; i < count; i++)
            {
                var len = Math.Min(Chunk, packed.Length - i * Chunk);
                var b = new byte[Header + len];
                b[0] = Magic0; b[1] = Magic1; b[2] = Version;
                BitConverter.GetBytes(_me).CopyTo(b, 3);
                BitConverter.GetBytes(id).CopyTo(b, 11);
                BitConverter.GetBytes((ushort)i).CopyTo(b, 15);
                BitConverter.GetBytes((ushort)count).CopyTo(b, 17);
                Buffer.BlockCopy(packed, i * Chunk, b, Header, len);
                _send(b);
            }
        }

        public void Receive(byte[] b, double now, MessageHandler handle)
        {
            if (b == null || b.Length < Header || b[0] != Magic0 || b[1] != Magic1 || b[2] != Version) return;
            var from = BitConverter.ToUInt64(b, 3);
            if (from == _me) return;
            int i = BitConverter.ToUInt16(b, 15), count = BitConverter.ToUInt16(b, 17);
            if (count == 0 || count > MaxChunks || i >= count) return;
            foreach (var old in _partials.Where(p => now - p.Value.Heard > 60).Select(p => p.Key).ToList()) _partials.Remove(old);

            var key = from + ":" + BitConverter.ToUInt32(b, 11);
            Partial part;
            if (!_partials.TryGetValue(key, out part))
            {
                if (_partials.Count >= 64) return;
                _partials[key] = part = new Partial { Pieces = new byte[count][] };
            }
            if (part.Pieces.Length != count || part.Pieces[i] != null) return;
            part.Pieces[i] = new byte[b.Length - Header];
            Buffer.BlockCopy(b, Header, part.Pieces[i], 0, b.Length - Header);
            part.Heard = now;
            if (++part.Got < count) return;
            _partials.Remove(key);

            using (var plain = Inflate(part.Pieces))
            using (var r = new BinaryReader(plain, Encoding.UTF8)) handle((Msg)r.ReadByte(), r);
        }

        static MemoryStream Inflate(byte[][] pieces)
        {
            var packed = new MemoryStream();
            foreach (var p in pieces) packed.Write(p, 0, p.Length);
            packed.Position = 0;
            var plain = new MemoryStream();
            using (var z = new DeflateStream(packed, CompressionMode.Decompress))
            {
                var buf = new byte[32768];
                int n;
                while ((n = z.Read(buf, 0, buf.Length)) > 0)
                {
                    plain.Write(buf, 0, n);
                    if (plain.Length > MaxInflated) throw new InvalidDataException("Message is too large");
                }
            }
            plain.Position = 0;
            return plain;
        }
    }
}
