using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace OrbitalInstaller.Engine
{
    /// <summary>One archive. Several mods can come out of the same one.</summary>
    public sealed class Archive { public string Sha256; public long Size; public string[] Urls; public string Label; }

    public sealed class Rule
    {
        public string Find, File, FindRegexp, InstallTo, As;
        public string[] Filter = new string[0], FilterRegexp = new string[0], IncludeOnly = new string[0], IncludeOnlyRegexp = new string[0];
        public bool MatchFiles;
    }

    public sealed class Mod { public string Id, Name, About, Version, Group, License; public Archive Archive; public Rule[] Rules; public long InstallSize; }

    /// <summary>The exact list of mods in this installer. Everyone who runs the same exe gets the same files.</summary>
    public sealed class Pack
    {
        public string Id; public List<Mod> Mods = new List<Mod>(); public List<Archive> Archives = new List<Archive>();
        public long DownloadSize { get { return Archives.Sum(a => a.Size); } }
        public long InstallSize { get { return Mods.Sum(m => m.InstallSize); } }

        public static Pack Load(string json, string salt)
        {
            var root = (Dictionary<string, object>)new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(json);
            var p = new Pack();
            foreach (Dictionary<string, object> m in (IEnumerable)root["mods"])
            {
                var id = (string)m["identifier"];
                var sha = ((string)((Dictionary<string, object>)m["download_hash"])["sha256"]).ToUpperInvariant();
                var arc = p.Archives.FirstOrDefault(a => a.Sha256 == sha);
                if (arc == null) p.Archives.Add(arc = new Archive { Sha256 = sha, Size = Convert.ToInt64(m["download_size"]), Urls = List(m, "download"), Label = (string)m["name"] });
                else arc.Urls = arc.Urls.Union(List(m, "download")).ToArray();
                object rules, size;
                m.TryGetValue("install", out rules);
                m.TryGetValue("install_size", out size);
                p.Mods.Add(new Mod
                {
                    Id = id, Name = (string)m["name"], About = Str(m, "abstract"), Version = (string)m["version"], Group = Str(m, "group"), License = string.Join(", ", List(m, "license")),
                    Archive = arc, InstallSize = Convert.ToInt64(size ?? 0),
                    Rules = rules == null ? new[] { new Rule { Find = id, InstallTo = "GameData" } } : ((IEnumerable)rules).Cast<Dictionary<string, object>>().Select(ReadRule).ToArray(),
                });
            }
            using (var h = SHA256.Create()) p.Id = BitConverter.ToString(h.ComputeHash(Encoding.UTF8.GetBytes(json + salt))).Replace("-", "").Substring(0, 12).ToLowerInvariant();
            return p;
        }

        static string Str(Dictionary<string, object> d, string k) { object o; return d.TryGetValue(k, out o) ? o as string ?? "" : ""; }
        static string[] List(Dictionary<string, object> d, string k)
        {
            object o;
            if (!d.TryGetValue(k, out o) || o == null) return new string[0];
            return o is string ? new[] { (string)o } : ((IEnumerable)o).Cast<string>().ToArray();
        }

        static readonly string[] Known = { "find", "file", "find_regexp", "install_to", "as", "filter", "filter_regexp", "include_only", "include_only_regexp", "find_matches_files", "comment", "optional", "description" };
        static Rule ReadRule(Dictionary<string, object> d)
        {
            var odd = d.Keys.FirstOrDefault(k => !Known.Contains(k));
            if (odd != null) throw new InvalidDataException("Install rule not understood: " + odd);
            object files;
            return new Rule
            {
                Find = Null(Str(d, "find")), File = Null(Str(d, "file")), FindRegexp = Null(Str(d, "find_regexp")), InstallTo = Str(d, "install_to"), As = Null(Str(d, "as")),
                Filter = List(d, "filter"), FilterRegexp = List(d, "filter_regexp"), IncludeOnly = List(d, "include_only"), IncludeOnlyRegexp = List(d, "include_only_regexp"),
                MatchFiles = d.TryGetValue("find_matches_files", out files) && files is bool && (bool)files,
            };
        }
        static string Null(string s) { return s == "" ? null : s; }
    }

    /// <summary>Decides where each file in an archive goes, following CKAN's install rules.</summary>
    public static class Placement
    {
        const RegexOptions Loose = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;

        /// <summary>Archive entry -> path below the game folder, for one mod.</summary>
        public static Dictionary<string, string> For(Mod mod, ICollection<string> entries)
        {
            var files = entries.Select(e => new { Raw = e, Path = e.Replace('\\', '/') }).Where(e => !e.Path.EndsWith("/")).ToList();
            var dirs = new HashSet<string>(StringComparer.Ordinal);
            foreach (var e in entries)
                for (var p = e.Replace('\\', '/'); p.LastIndexOf('/') > 0;) { p = p.Substring(0, p.LastIndexOf('/')); if (!dirs.Add(p)) break; }

            var result = new Dictionary<string, string>();
            foreach (var r in mod.Rules)
            {
                var want = r.File != null ? new Regex("^" + Regex.Escape(r.File.Trim('/')) + "$", Loose)
                         : r.FindRegexp != null ? new Regex(r.FindRegexp, Loose)
                         : new Regex("(?:^|/)" + Regex.Escape(r.Find.Trim('/')) + "$", Loose);
                IEnumerable<string> candidates = dirs;
                if (r.File != null || r.MatchFiles) candidates = dirs.Concat(files.Select(f => f.Path));
                // The match nearest the top of the archive wins, as in CKAN.
                var top = candidates.Where(c => want.IsMatch(c)).OrderBy(c => c.Length).ThenBy(c => c, StringComparer.Ordinal).FirstOrDefault();
                if (top == null) throw new InvalidDataException(mod.Name + " is packed differently than expected (" + (r.File ?? r.FindRegexp ?? r.Find) + " is missing)");
                var strip = top.LastIndexOf('/') + 1;

                var any = false;
                foreach (var f in files)
                {
                    if (f.Path != top && !f.Path.StartsWith(top + "/", StringComparison.Ordinal)) continue;
                    if (Skip(r, f.Path)) continue;
                    var rel = f.Path.Substring(strip);
                    if (r.As != null) { var slash = rel.IndexOf('/'); rel = r.As + (slash < 0 ? "" : rel.Substring(slash)); }
                    result[f.Raw] = Safe(Folder(r.InstallTo) + rel);
                    any = true;
                }
                if (!any) throw new InvalidDataException(mod.Name + ": nothing to install from " + top);
            }
            return result;
        }

        static bool Skip(Rule r, string path)
        {
            var parts = path.Split('/');
            var last = parts[parts.Length - 1];
            if (last.Equals("Thumbs.db", StringComparison.OrdinalIgnoreCase) || last == ".DS_Store" || parts.Contains("__MACOSX")) return true;
            if (r.Filter.Any(f => parts.Any(p => p.Equals(f, StringComparison.OrdinalIgnoreCase))) || r.FilterRegexp.Any(x => Regex.IsMatch(path, x, RegexOptions.CultureInvariant))) return true;
            if (r.IncludeOnly.Length + r.IncludeOnlyRegexp.Length == 0) return false;
            return !r.IncludeOnly.Any(f => parts.Any(p => p.Equals(f, StringComparison.OrdinalIgnoreCase))) && !r.IncludeOnlyRegexp.Any(x => Regex.IsMatch(path, x, RegexOptions.CultureInvariant));
        }

        static string Folder(string to)
        {
            to = to.Trim('/');
            var top = to.Split('/')[0];
            if (top == "GameData" || top == "Ships") return to + "/";
            throw new InvalidDataException("This pack does not install to " + to);
        }

        /// <summary>No archive may write outside the game folder.</summary>
        static string Safe(string path)
        {
            foreach (var p in path.Split('/'))
                if (p == "" || p == "." || p == ".." || p.IndexOfAny(new[] { ':', '*', '?', '"', '<', '>', '|' }) >= 0 || p.EndsWith(" ") || p.EndsWith(".")) throw new InvalidDataException("Bad file name in archive: " + path);
            return path;
        }
    }
}
