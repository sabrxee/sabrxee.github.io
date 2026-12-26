using System;
using System.Collections.Generic;
using System.IO;
using UnityEngine;

namespace OrbitalCoop
{
    /// <summary>Small helpers around the game. Enum values are looked up by name so a wrong number can never sneak in.</summary>
    static class Game
    {
        public static T Named<T>(string name) where T : struct { return (T)Enum.Parse(typeof(T), name); }

        public static ControlTypes Locks(params string[] names)
        {
            ulong all = 0;
            foreach (var n in names)
                if (Enum.IsDefined(typeof(ControlTypes), n)) all |= Convert.ToUInt64(Enum.Parse(typeof(ControlTypes), n));
                else Log("no control lock called " + n);
            return (ControlTypes)all;
        }

        public static string Root { get { return Path.GetFullPath(KSPUtil.ApplicationRootPath); } }
        public static string Data { get { var p = Path.Combine(Root, "GameData/OrbitalCoop/PluginData"); Directory.CreateDirectory(p); return p; } }

        static string _pack;
        /// <summary>Identifies the exact mod set, written by the installer. Two players must match.</summary>
        public static string Pack
        {
            get
            {
                if (_pack != null) return _pack;
                try { _pack = File.ReadAllText(Path.Combine(Root, "GameData/OrbitalCoop/pack.txt")).Trim(); } catch (IOException) { _pack = "unknown"; }
                return _pack;
            }
        }

        static ScreenMessageStyle? _style;
        public static void Say(string text)
        {
            if (_style == null) _style = Named<ScreenMessageStyle>("UPPER_CENTER");
            ScreenMessages.PostScreenMessage(text, 6f, _style.Value);
        }

        public static void Log(string text) { Debug.Log("[OrbitalCoop] " + text); }
        public static void Error(string what, Exception e) { Debug.LogError("[OrbitalCoop] " + what + ": " + e); }
    }

    /// <summary>A handful of remembered choices in one readable file.</summary>
    static class Prefs
    {
        static Dictionary<string, string> _v;
        static string FilePath { get { return Path.Combine(Game.Data, "settings.txt"); } }
        static Dictionary<string, string> V
        {
            get
            {
                if (_v != null) return _v;
                _v = new Dictionary<string, string>();
                try { foreach (var l in File.ReadAllLines(FilePath)) { var e = l.IndexOf('='); if (e > 0) _v[l.Substring(0, e)] = l.Substring(e + 1); } }
                catch (IOException) { /* first run */ }
                return _v;
            }
        }
        public static string Get(string key, string fallback) { string s; return V.TryGetValue(key, out s) ? s : fallback; }
        public static int Get(string key, int fallback) { int i; return int.TryParse(Get(key, ""), out i) ? i : fallback; }
        public static void Set(string key, object value)
        {
            var s = value.ToString();
            if (Get(key, null) == s) return;
            V[key] = s;
            try { var l = new List<string>(); foreach (var kv in V) l.Add(kv.Key + "=" + kv.Value); File.WriteAllLines(FilePath, l.ToArray()); }
            catch (Exception e) { Game.Error("saving settings", e); }
        }
    }
}
