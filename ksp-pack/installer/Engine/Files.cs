using System;
using System.IO;
using System.Security.Cryptography;
using System.Threading;

namespace OrbitalInstaller.Engine
{
    /// <summary>File work that copes with long paths, read-only files and virus scanners that hold a file for a moment.</summary>
    public static class Files
    {
        static readonly bool Windows = Path.DirectorySeparatorChar == '\\';

        /// <summary>Some mods go past the old 260 character limit when Steam sits in a deep folder.</summary>
        public static string Long(string p)
        {
            if (!Windows || p.StartsWith(@"\\")) return p.Replace('/', Path.DirectorySeparatorChar);
            return @"\\?\" + Path.GetFullPath(p).Replace('/', '\\');
        }

        public static string In(string root, string rel) { return Path.Combine(root, rel.Replace('/', Path.DirectorySeparatorChar)); }
        public static bool HasFile(string p) { return File.Exists(Long(p)); }
        public static bool HasDir(string p) { return Directory.Exists(Long(p)); }
        public static bool Has(string p) { return HasFile(p) || HasDir(p); }
        public static void MakeDir(string p) { Directory.CreateDirectory(Long(p)); }

        public static void Retry(Action a)
        {
            for (var i = 0; ; i++)
                try { a(); return; }
                catch (Exception e) when (i < 12 && (e is IOException || e is UnauthorizedAccessException) && !(e is FileNotFoundException) && !(e is DirectoryNotFoundException)) { Thread.Sleep(100 + i * 100); }
        }

        /// <summary>Moves a file or folder within one drive. Instant, and either happens or does not.</summary>
        public static void Move(string from, string to)
        {
            MakeDir(Path.GetDirectoryName(to));
            Retry(() => { if (HasDir(from)) Directory.Move(Long(from), Long(to)); else File.Move(Long(from), Long(to)); });
        }

        public static void Delete(string p)
        {
            if (HasFile(p)) { Retry(() => { File.SetAttributes(Long(p), FileAttributes.Normal); File.Delete(Long(p)); }); return; }
            if (!HasDir(p)) return;
            Retry(() =>
            {
                if (!Directory.Exists(Long(p))) return;
                foreach (var f in Directory.GetFiles(Long(p), "*", SearchOption.AllDirectories)) { var a = File.GetAttributes(f); if ((a & FileAttributes.ReadOnly) != 0) File.SetAttributes(f, FileAttributes.Normal); }
                Directory.Delete(Long(p), true);
            });
        }

        public static string Sha256(string p, Action<long> read = null, CancellationToken cancel = default(CancellationToken))
        {
            using (var h = SHA256.Create())
            using (var s = new FileStream(Long(p), FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 20))
            {
                var b = new byte[1 << 20]; int n;
                while ((n = s.Read(b, 0, b.Length)) > 0) { cancel.ThrowIfCancellationRequested(); h.TransformBlock(b, 0, n, null, 0); if (read != null) read(n); }
                h.TransformFinalBlock(b, 0, 0);
                return BitConverter.ToString(h.Hash).Replace("-", "");
            }
        }

        static readonly uint[] Table = MakeTable();
        static uint[] MakeTable() { var t = new uint[256]; for (uint i = 0; i < 256; i++) { var c = i; for (var k = 0; k < 8; k++) c = (c & 1) != 0 ? 0xEDB88320 ^ (c >> 1) : c >> 1; t[i] = c; } return t; }
        public static uint Crc(uint crc, byte[] b, int n) { crc = ~crc; for (var i = 0; i < n; i++) crc = Table[(crc ^ b[i]) & 0xFF] ^ (crc >> 8); return ~crc; }
        public static uint CrcOf(string p) { using (var s = new FileStream(Long(p), FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 18)) { var b = new byte[1 << 18]; int n; uint c = 0; while ((n = s.Read(b, 0, b.Length)) > 0) c = Crc(c, b, n); return c; } }
    }
}
