using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Threading;
using System.Threading.Tasks;

namespace OrbitalInstaller.Engine
{
    /// <summary>Fetches the archives several at a time, continues half-finished ones, and accepts a file only if its SHA-256 matches.</summary>
    public sealed class Downloader
    {
        readonly string _folder; readonly CancellationToken _cancel;
        long _done; readonly ConcurrentDictionary<string, long> _part = new ConcurrentDictionary<string, long>();
        public long Done { get { return Interlocked.Read(ref _done) + _part.Values.Sum(); } }
        public int Retries;
        /// <summary>Length of the first wait after a failure; tests shorten it.</summary>
        public static int WaitMs = 1000;
        public string Now { get { return string.Join(", ", _part.Keys.Take(3)); } }
        public Downloader(string folder, CancellationToken cancel)
        {
            _folder = folder; _cancel = cancel;
            ServicePointManager.DefaultConnectionLimit = 16;
            ServicePointManager.Expect100Continue = false;
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        }

        public string PathOf(Archive a) { return Path.Combine(_folder, a.Sha256.ToLowerInvariant() + ".zip"); }

        public void Fetch(IEnumerable<Archive> archives, int atOnce)
        {
            Files.MakeDir(_folder);
            var queue = new ConcurrentQueue<Archive>(archives.OrderByDescending(a => a.Size));
            var errors = new ConcurrentQueue<Exception>();
            var workers = Enumerable.Range(0, atOnce).Select(_ => Task.Factory.StartNew(() =>
            {
                Archive a;
                while (errors.IsEmpty && queue.TryDequeue(out a))
                    try { One(a); } catch (Exception e) { errors.Enqueue(e); }
            }, TaskCreationOptions.LongRunning)).ToArray();
            Task.WaitAll(workers);
            _cancel.ThrowIfCancellationRequested();
            Exception first;
            if (errors.TryDequeue(out first)) throw first;
        }

        void One(Archive a)
        {
            var final = PathOf(a); var part = final + ".part";
            try
            {
                if (Files.HasFile(final))
                {
                    if (new FileInfo(Files.Long(final)).Length == a.Size && Files.Sha256(final, null, _cancel) == a.Sha256) { Interlocked.Add(ref _done, a.Size); return; }
                    Files.Delete(final);
                }
                Exception last = null;
                int tries = Math.Max(6, a.Urls.Length * 4), stuck = 0;
                long best = 0;
                for (var i = 0; stuck < tries; i++)
                {
                    if (i > 0) { Interlocked.Increment(ref Retries); _cancel.WaitHandle.WaitOne(Math.Min(20 * WaitMs, WaitMs << Math.Min(stuck, 5))); }
                    _cancel.ThrowIfCancellationRequested();
                    try
                    {
                        Get(a, a.Urls[i % a.Urls.Length], part);
                        if (new FileInfo(Files.Long(part)).Length != a.Size || Files.Sha256(part, null, _cancel) != a.Sha256)
                        {
                            Files.Delete(part);
                            throw new InvalidDataException("the file does not match the one this pack was made with");
                        }
                        Files.Retry(() => File.Move(Files.Long(part), Files.Long(final)));
                        long gone; _part.TryRemove(a.Label, out gone);
                        Interlocked.Add(ref _done, a.Size);
                        return;
                    }
                    catch (Exception e) when (e is WebException || e is IOException || e is InvalidDataException) 
                    {
                        if (!(last is InvalidDataException)) last = e;     // "wrong file" says more than "connection cut"
                        // A line that keeps dropping but keeps moving may take as long as it needs; only getting nowhere counts.
                        var have = Files.HasFile(part) ? new FileInfo(Files.Long(part)).Length : 0;
                        if (have > best) { best = have; stuck = 0; } else stuck++;
                        if (IsDiskFull(e)) throw new IOException("The drive is full. Free some space and run the installer again; it continues where it stopped.");
                    }
                }
                throw new IOException("Could not download " + a.Label + " after " + tries + " tries: " + last.Message + "\nCheck your internet and run the installer again; it continues where it stopped.", last);
            }
            finally { long gone; _part.TryRemove(a.Label, out gone); }
        }

        static bool IsDiskFull(Exception e) { var c = e.HResult & 0xFFFF; return e is IOException && (c == 0x70 || c == 0x27); }

        void Get(Archive a, string url, string part)
        {
            var have = Files.HasFile(part) ? new FileInfo(Files.Long(part)).Length : 0;
            if (have > a.Size) { Files.Delete(part); have = 0; }
            _part[a.Label] = have;
            if (have == a.Size) return;
            var q = (HttpWebRequest)WebRequest.Create(url);
            q.UserAgent = "OrbitalCoopInstaller/1.0"; q.Timeout = 30000; q.ReadWriteTimeout = 30000; q.AllowAutoRedirect = true; q.AutomaticDecompression = DecompressionMethods.None;
            if (have > 0) q.AddRange(have);
            using (_cancel.Register(q.Abort))
            using (var r = (HttpWebResponse)q.GetResponse())
            {
                if (have > 0 && r.StatusCode != HttpStatusCode.PartialContent) { have = 0; _part[a.Label] = 0; }    // this server starts over
                using (var from = r.GetResponseStream())
                using (var to = new FileStream(Files.Long(part), have > 0 ? FileMode.Append : FileMode.Create, FileAccess.Write, FileShare.None, 1 << 17))
                {
                    var b = new byte[1 << 17]; int n;
                    while ((n = from.Read(b, 0, b.Length)) > 0)
                    {
                        _cancel.ThrowIfCancellationRequested();
                        to.Write(b, 0, n); have += n; _part[a.Label] = have;
                        if (have > a.Size) throw new InvalidDataException("the server sent the wrong file");
                    }
                }
            }
            if (have < a.Size) throw new IOException("the connection was cut");
        }
    }
}
