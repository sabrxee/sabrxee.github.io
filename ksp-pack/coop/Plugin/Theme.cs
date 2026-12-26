using System.Collections.Generic;
using UnityEngine;

namespace OrbitalCoop
{
    /// <summary>One look for every window: dark slate, one blue accent, one font, 8 px rhythm.</summary>
    static class Theme
    {
        public static readonly Color Bg = Hex(0x141A22, 0.97f), Card = Hex(0x1E2631), Line = Hex(0x334052), Accent = Hex(0x2F7DF6), AccentHot = Hex(0x4C92FF), Text = Hex(0xE9EEF5), Dim = Hex(0x9AA8BA), Good = Hex(0x4CC38A), Warn = Hex(0xF2B84B), Bad = Hex(0xF0716B);
        // Readable apart from each other, and paired with the player's name everywhere so colour is never the only cue.
        static readonly Color[] People = { Hex(0x5AA9FF), Hex(0xFFB454), Hex(0x7BD88F), Hex(0xE58CFF), Hex(0xFF8A80), Hex(0x4DD0E1) };

        public static GUIStyle Window, Title, Body, Small, Button, Primary, Quiet, Field, CardBox, Code, Tag;
        static readonly Dictionary<Color, Texture2D> Flat = new Dictionary<Color, Texture2D>();

        static Color Hex(int rgb, float a = 1f) { return new Color((rgb >> 16 & 255) / 255f, (rgb >> 8 & 255) / 255f, (rgb & 255) / 255f, a); }
        public static Color Of(string player) { var h = 17; foreach (var c in player) h = unchecked(h * 31 + c); return People[(h & 0x7fffffff) % People.Length]; }

        /// <summary>A rounded, bordered tile that stretches from its middle.</summary>
        static Texture2D Tile(Color fill, Color border, int radius)
        {
            const int n = 32;
            var t = new Texture2D(n, n, TextureFormat.ARGB32, false) { hideFlags = HideFlags.HideAndDontSave, filterMode = FilterMode.Bilinear, wrapMode = TextureWrapMode.Clamp };
            for (var y = 0; y < n; y++)
                for (var x = 0; x < n; x++)
                {
                    float cx = Mathf.Clamp(x, radius, n - 1 - radius), cy = Mathf.Clamp(y, radius, n - 1 - radius);
                    var d = radius - Mathf.Sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy));
                    var edge = Mathf.Min(d, Mathf.Min(Mathf.Min(x, n - 1 - x), Mathf.Min(y, n - 1 - y)) + 0.5f);
                    var c = Color.Lerp(border, fill, Mathf.Clamp01(edge - 0.5f));
                    c.a *= Mathf.Clamp01(d + 0.5f);
                    t.SetPixel(x, y, c);
                }
            t.Apply(false, true);
            return t;
        }

        static GUIStyle Box(Color fill, Color border, int radius, int padX, int padY)
        {
            var s = new GUIStyle { border = new RectOffset(10, 10, 10, 10), padding = new RectOffset(padX, padX, padY, padY), margin = new RectOffset(0, 0, 0, 0) };
            s.normal.background = Tile(fill, border, radius);
            s.normal.textColor = Text;
            return s;
        }

        static GUIStyle Click(Color fill, Color hot, Color down, Color border)
        {
            var s = Box(fill, border, 7, 14, 9);
            s.hover.background = Tile(hot, border, 7); s.hover.textColor = Text;
            s.active.background = Tile(down, border, 7); s.active.textColor = Text;
            s.alignment = TextAnchor.MiddleCenter; s.fontSize = 15; s.fontStyle = FontStyle.Bold; s.stretchWidth = true;
            return s;
        }

        static GUIStyle Words(int size, Color color, FontStyle style) { var s = new GUIStyle { fontSize = size, fontStyle = style, wordWrap = true, richText = false }; s.normal.textColor = color; return s; }

        public static void Init()
        {
            if (Window != null && Window.normal.background != null) return;
            Window = Box(Bg, Line, 10, 18, 16); CardBox = Box(Card, Line, 8, 14, 12);
            Title = Words(20, Text, FontStyle.Bold); Body = Words(15, Text, FontStyle.Normal); Small = Words(13, Dim, FontStyle.Normal);
            Button = Click(Card, Hex(0x2A3543), Hex(0x18202A), Line); Primary = Click(Accent, AccentHot, Hex(0x2465CC), Accent); Quiet = Click(Hex(0x141A22, 0f), Hex(0x2A3543), Hex(0x18202A), Hex(0x141A22, 0f));
            Quiet.normal.textColor = Dim; Quiet.fontStyle = FontStyle.Normal; Quiet.fontSize = 13; Quiet.padding = new RectOffset(8, 8, 5, 5);
            Field = Box(Hex(0x0D1218), Line, 6, 12, 10); Field.fontSize = 16; Field.focused.background = Tile(Hex(0x0D1218), Accent, 6); Field.focused.textColor = Text; Field.clipping = TextClipping.Clip; Field.stretchWidth = true;
            Code = Words(20, Text, FontStyle.Bold); Code.alignment = TextAnchor.MiddleCenter; Code.wordWrap = false;
            Tag = Box(Bg, Line, 6, 8, 4); Tag.fontSize = 13; Tag.fontStyle = FontStyle.Bold; Tag.wordWrap = false;
        }

        /// <summary>Everything is drawn for a 1080-line screen and scaled from there, so it reads the same at 1440p and 4K.</summary>
        public static float Scale { get { return Mathf.Clamp(Screen.height / 1080f, 0.75f, 3f); } }

        public static void Label(string text, GUIStyle style, Color color)
        {
            var old = GUI.contentColor; GUI.contentColor = color == style.normal.textColor ? old : new Color(color.r / Mathf.Max(0.01f, style.normal.textColor.r), color.g / Mathf.Max(0.01f, style.normal.textColor.g), color.b / Mathf.Max(0.01f, style.normal.textColor.b), 1f);
            GUILayout.Label(text, style); GUI.contentColor = old;
        }

        public static bool Btn(string text, GUIStyle style, bool enabled, params GUILayoutOption[] o)
        {
            var old = GUI.enabled; GUI.enabled = old && enabled;
            var hit = GUILayout.Button(text, style, o);
            GUI.enabled = old; return hit;
        }
    }

    /// <summary>A draggable window that keeps on screen and stops clicks from falling through to the hangar behind it.</summary>
    sealed class Panel
    {
        readonly int _id; readonly string _key; readonly string _lockId; readonly float _w; Rect _r; bool _locked, _placed; readonly ControlTypes _locks;
        public Panel(int id, string key, float width, ControlTypes locks) { _id = id; _key = key; _w = width; _lockId = "OrbitalCoop_" + key; _locks = locks; }

        public void Draw(Vector2 start, GUI.WindowFunction body)
        {
            Theme.Init();
            var k = Theme.Scale; float sw = Screen.width / k, sh = Screen.height / k;
            if (!_placed) { _placed = true; _r = new Rect(Prefs.Get(_key + "X", (int)(sw * start.x)), Prefs.Get(_key + "Y", (int)(sh * start.y)), _w, 0); }
            var old = GUI.matrix; GUI.matrix = Matrix4x4.Scale(new Vector3(k, k, 1));
            if (Event.current.type == EventType.Layout) _r.height = 0;          // shrink to fit what is shown now
            _r = GUILayout.Window(_id, _r, body, "", Theme.Window, GUILayout.Width(_w));
            _r.x = Mathf.Clamp(_r.x, 0, Mathf.Max(0, sw - _w)); _r.y = Mathf.Clamp(_r.y, 0, Mathf.Max(0, sh - Mathf.Max(60, _r.height)));
            if (Event.current.type == EventType.Repaint) Guard(_r.Contains(Event.current.mousePosition));
            if (Event.current.rawType == EventType.MouseUp) { Prefs.Set(_key + "X", (int)_r.x); Prefs.Set(_key + "Y", (int)_r.y); }
            GUI.matrix = old;
        }

        void Guard(bool over)
        {
            if (over == _locked) return;
            _locked = over;
            if (over) InputLockManager.SetControlLock(_locks, _lockId); else InputLockManager.RemoveControlLock(_lockId);
        }
        public void Release() { Guard(false); }
    }
}
