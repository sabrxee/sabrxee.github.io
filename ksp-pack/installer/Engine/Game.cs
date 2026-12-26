using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace OrbitalInstaller.Engine
{
    /// <summary>Finds Kerbal Space Program and checks that a folder really is a usable copy.</summary>
    public static class Game
    {
        public const string AppId = "220200", Exe = "KSP_x64.exe";
        const int WantedBuild = 3190;       // 1.12.5

        public static List<string> Find()
        {
            var found = new List<string>();
            Action<string> add = p => { try { if (p != null && File.Exists(Path.Combine(p, Exe)) && !found.Contains(Path.GetFullPath(p), StringComparer.OrdinalIgnoreCase)) found.Add(Path.GetFullPath(p)); } catch (ArgumentException) { } };
            foreach (var steam in SteamFolders())
                foreach (var lib in Libraries(steam))
                {
                    var apps = Path.Combine(lib, "steamapps");
                    var manifest = Path.Combine(apps, "appmanifest_" + AppId + ".acf");
                    var name = "Kerbal Space Program";
                    try { if (File.Exists(manifest)) { var m = Regex.Match(File.ReadAllText(manifest), "\"installdir\"\\s+\"([^\"]+)\""); if (m.Success) name = m.Groups[1].Value; } } catch (IOException) { }
                    add(Path.Combine(apps, "common", name));
                }
            foreach (var d in DriveInfo.GetDrives().Where(d => d.DriveType == DriveType.Fixed).Select(d => d.RootDirectory.FullName))
                foreach (var p in new[] { @"SteamLibrary\steamapps\common\Kerbal Space Program", @"Steam\steamapps\common\Kerbal Space Program", @"GOG Games\Kerbal Space Program", @"GOG Galaxy\Games\Kerbal Space Program", @"Program Files\Epic Games\KerbalSpaceProgram\English", @"Program Files\Epic Games\KerbalSpaceProgram", @"Games\Kerbal Space Program", "Kerbal Space Program" })
                    add(Path.Combine(d, p));
            return found;
        }

        static IEnumerable<string> SteamFolders()
        {
            foreach (var k in new[] { @"HKEY_CURRENT_USER\Software\Valve\Steam|SteamPath", @"HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Valve\Steam|InstallPath", @"HKEY_LOCAL_MACHINE\SOFTWARE\Valve\Steam|InstallPath" })
            {
                string v = null;
                try { v = Registry.GetValue(k.Split('|')[0], k.Split('|')[1], null) as string; } catch (Exception e) when (e is IOException || e is System.Security.SecurityException) { }
                if (!string.IsNullOrEmpty(v)) yield return v;
            }
            yield return @"C:\Program Files (x86)\Steam";
        }

        public static IEnumerable<string> Libraries(string steam)
        {
            yield return steam;
            string t = "";
            try { t = File.ReadAllText(Path.Combine(steam, "steamapps", "libraryfolders.vdf")); } catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { }
            foreach (Match m in Regex.Matches(t, "\"path\"\\s+\"([^\"]+)\"")) yield return m.Groups[1].Value.Replace(@"\\", @"\");
        }

        /// <summary>Null when the folder is fine, otherwise what is wrong in plain words.</summary>
        public static string Problem(string root)
        {
            if (string.IsNullOrWhiteSpace(root)) return "Choose the folder that contains KSP_x64.exe.";
            if (!Directory.Exists(root)) return "That folder does not exist.";
            if (!File.Exists(Path.Combine(root, Exe)) || !Directory.Exists(Path.Combine(root, "GameData", "Squad")))
                return Directory.Exists(Path.Combine(root, "KSP2_x64_Data")) ? "That is Kerbal Space Program 2. This pack is for the first game." : "That is not a Kerbal Space Program folder. Choose the one that contains KSP_x64.exe.";
            var build = Build(root);
            if (build != 0 && build != WantedBuild) return "This copy is " + Version(root) + ". The pack needs 1.12.5, so update the game first.";
            if (build == 0 && Version(root) != "1.12.5") return "Could not confirm the game version. The pack needs 1.12.5.";
            return null;
        }

        static int Build(string root)
        {
            foreach (var f in new[] { "buildID64.txt", "buildID.txt" })
                try { var m = Regex.Match(File.ReadAllText(Path.Combine(root, f)), @"build id\s*=\s*0*(\d+)", RegexOptions.IgnoreCase); if (m.Success) return int.Parse(m.Groups[1].Value); } catch (IOException) { }
            return 0;
        }
        static string Version(string root)
        {
            try { var m = Regex.Match(File.ReadAllText(Path.Combine(root, "readme.txt")), @"Version\s+(\d+\.\d+\.\d+)"); if (m.Success) return m.Groups[1].Value; } catch (IOException) { }
            return "a different version";
        }

        public static bool HasDlc(string root, string name) { return Directory.Exists(Path.Combine(root, "GameData", "SquadExpansion", name)); }
        public static bool Running() { return Process.GetProcessesByName("KSP_x64").Length + Process.GetProcessesByName("KSP").Length > 0; }

        public static bool CanWrite(string root)
        {
            var t = Path.Combine(root, "GameData", "orbital-write-test-" + Guid.NewGuid().ToString("N"));
            try { File.WriteAllText(t, ""); File.Delete(t); return true; } catch (Exception e) when (e is IOException || e is UnauthorizedAccessException) { return false; }
        }
    }

    /// <summary>Graphics presets. Only touches settings the game itself already wrote, so a wrong guess cannot break anything.</summary>
    public static class Graphics
    {
        public static readonly string[] Names = { "Fastest", "Balanced", "Prettiest" };
        static readonly Dictionary<string, string[]> Values = new Dictionary<string, string[]>
        {
            { "TEXTURE_QUALITY", new[] { "1", "0", "0" } },                 // 0 = full size, 1 = half
            { "ANTI_ALIASING", new[] { "0", "0", "0" } },                   // the pack's lighting mod cannot use it
            { "LIGHT_QUALITY", new[] { "2", "6", "8" } },
            { "SHADOWS_QUALITY", new[] { "1", "2", "4" } },
            { "TERRAIN_SHADER_QUALITY", new[] { "2", "3", "3" } },
            { "PLANET_SCATTER", new[] { "False", "True", "True" } },
            { "PLANET_SCATTER_FACTOR", new[] { "0", "0.3", "0.7" } },
            { "AERO_FX_QUALITY", new[] { "0", "2", "3" } },
            { "SURFACE_FX", new[] { "False", "True", "True" } },
            { "HIGHLIGHT_FX", new[] { "False", "False", "True" } },         // the glow outline costs a full extra pass per ship
            { "AMBIENT_OCCLUSION", new[] { "False", "False", "False" } },
            { "REFLECTION_PROBE_REFRESH_MODE", new[] { "0", "1", "1" } },
            { "REFLECTION_PROBE_TEXTURE_RESOLUTION", new[] { "0", "1", "2" } },
            { "COMET_SHOW_GEYSERS", new[] { "False", "True", "True" } },
            { "COMET_MAXIMUM_GEYSERS", new[] { "0", "8", "20" } },
            { "PHYSICS_FRAME_DT_LIMIT", new[] { "0.03", "0.04", "0.04" } }, // a huge ship slows the clock instead of the frame rate
        };

        /// <summary>False when the game has never been started and has no settings file yet.</summary>
        public static bool Apply(string root, int preset)
        {
            var path = Path.Combine(root, "settings.cfg");
            if (!File.Exists(path)) return false;
            var lines = File.ReadAllLines(path);
            var inTerrain = false;
            for (var i = 0; i < lines.Length; i++)
            {
                if (lines[i].Trim() == "TERRAIN") inTerrain = true;
                var m = Regex.Match(lines[i], @"^(\s*)(\w+) = (.*)$");
                if (!m.Success) continue;
                string[] v;
                if (inTerrain && m.Groups[2].Value == "preset") { lines[i] = m.Groups[1].Value + "preset = High"; inTerrain = false; }       // both players need the same ground
                else if (m.Groups[1].Value == "" && Values.TryGetValue(m.Groups[2].Value, out v)) lines[i] = m.Groups[2].Value + " = " + v[preset];
            }
            var tmp = path + ".new";
            File.WriteAllLines(tmp, lines);
            File.Copy(tmp, path, true); File.Delete(tmp);
            return true;
        }
    }
}
