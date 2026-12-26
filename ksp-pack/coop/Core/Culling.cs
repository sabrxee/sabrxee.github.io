using System;
using System.Collections.Generic;

namespace OrbitalCoop.Core
{
    /// <summary>An axis-aligned box in the ship's own frame.</summary>
    public struct Box
    {
        public float X0, Y0, Z0, X1, Y1, Z1;
        public static readonly Box Empty = new Box { X0 = float.MaxValue, Y0 = float.MaxValue, Z0 = float.MaxValue, X1 = float.MinValue, Y1 = float.MinValue, Z1 = float.MinValue };
        public bool Valid { get { return X1 >= X0 && Y1 >= Y0 && Z1 >= Z0; } }
        public void Add(float x, float y, float z) { X0 = Math.Min(X0, x); Y0 = Math.Min(Y0, y); Z0 = Math.Min(Z0, z); X1 = Math.Max(X1, x); Y1 = Math.Max(Y1, y); Z1 = Math.Max(Z1, z); }
        public void Add(Box b) { if (!b.Valid) return; Add(b.X0, b.Y0, b.Z0); Add(b.X1, b.Y1, b.Z1); }
        public bool Holds(Box b, float slack) { return Valid && b.Valid && b.X0 >= X0 - slack && b.Y0 >= Y0 - slack && b.Z0 >= Z0 - slack && b.X1 <= X1 + slack && b.Y1 <= Y1 + slack && b.Z1 <= Z1 + slack; }
        public bool Holds(float x, float y, float z, float slack) { return Valid && x >= X0 - slack && y >= Y0 - slack && z >= Z0 - slack && x <= X1 + slack && y <= Y1 + slack && z <= Z1 + slack; }
        public float Radius { get { if (!Valid) return 0; float a = X1 - X0, b = Y1 - Y0, c = Z1 - Z0; return 0.5f * (float)Math.Sqrt(a * a + b * b + c * c); } }
        public float Distance(float x, float y, float z) { float a = (X0 + X1) / 2 - x, b = (Y0 + Y1) / 2 - y, c = (Z0 + Z1) / 2 - z; return (float)Math.Sqrt(a * a + b * b + c * c); }
    }

    /// <summary>Unknown is a shield from some other mod: while one is on the ship, nobody can tell which shield covers what.</summary>
    public enum Shell : byte { None, Fairing, Bay, LeakyBay, Unknown }

    /// <summary>What the renderer needs to know about one part.</summary>
    public sealed class CullPart
    {
        public Box Box; public bool Shielded; public Shell Shell;      // Shell is set only while it is closed
        public bool Hidden, NoShadow;                                   // the decision, kept between passes
        public bool Sealed, Tiny;
    }

    /// <summary>
    /// Decides what need not be sent to the graphics card because it cannot be seen: parts sealed inside something closed,
    /// parts smaller than a pixel, and shadows of parts a few pixels big. When in doubt the part is drawn.
    /// </summary>
    public static class Culling
    {
        public const float HideBelow = 0.8f, ShowAbove = 1.2f, ShadowBelow = 3f, ShadowAbove = 4.5f;   // pixels across

        /// <summary>Height in pixels of something <paramref name="size"/> metres big at a distance.</summary>
        public static float Pixels(float size, float distance, float fovDegrees, float screenHeight)
        {
            if (distance <= 0.01f || float.IsNaN(distance) || float.IsNaN(size) || fovDegrees <= 0) return float.MaxValue;
            return size / distance * screenHeight / (2f * (float)Math.Tan(fovDegrees * Math.PI / 360.0));
        }

        /// <summary>Camera position is in the ship's frame. Changes Hidden, NoShadow and Sealed on each part.</summary>
        public static void Decide(List<CullPart> parts, float camX, float camY, float camZ, float fov, float screenHeight)
        {
            var fairing = false; var unknown = false; var cargo = Box.Empty;
            foreach (var p in parts) { if (p.Shell == Shell.Fairing) fairing = true; if (p.Shell == Shell.Unknown) unknown = true; }
            foreach (var p in parts)
            {
                p.Sealed = false;
                if (!p.Shielded || p.Shell != Shell.None || !p.Box.Valid) continue;     // a closed bay in a fairing is still drawn, which is only a small loss
                var inBay = false; var ok = false;
                foreach (var s in parts)
                {
                    if (s.Shell != Shell.Bay && s.Shell != Shell.LeakyBay) continue;
                    if (!s.Box.Holds(p.Box.X0 / 2 + p.Box.X1 / 2, p.Box.Y0 / 2 + p.Box.Y1 / 2, p.Box.Z0 / 2 + p.Box.Z1 / 2, 0)) continue;
                    inBay = true;
                    if (s.Shell == Shell.Bay && s.Box.Holds(p.Box, 0.02f) && !s.Box.Holds(camX, camY, camZ, 0.5f)) { ok = true; break; }
                }
                // The game itself worked out what a fairing covers from the fairing's real outline.
                if (!inBay && fairing && !unknown) { p.Sealed = true; cargo.Add(p.Box); }
                else p.Sealed = ok;
            }
            // A camera in among the cargo means someone is looking from inside.
            var inside = cargo.Valid && cargo.Holds(camX, camY, camZ, 1f + cargo.Radius * 0.15f);
            foreach (var p in parts)
            {
                if (!p.Box.Valid) { p.Hidden = p.NoShadow = p.Sealed = p.Tiny = false; continue; }
                if (inside && p.Sealed && !InBay(p, parts)) p.Sealed = false;
                var px = Pixels(2 * p.Box.Radius, Math.Max(0.01f, p.Box.Distance(camX, camY, camZ) - p.Box.Radius), fov, screenHeight);
                p.Tiny = px < (p.Tiny ? ShowAbove : HideBelow);
                p.Hidden = p.Sealed || p.Tiny;
                p.NoShadow = px < (p.NoShadow ? ShadowAbove : ShadowBelow);
            }
        }
        static bool InBay(CullPart p, List<CullPart> parts) { foreach (var s in parts) if (s.Shell == Shell.Bay && s.Box.Holds(p.Box, 0.02f)) return true; return false; }

        /// <summary>
        /// How far shadows must reach when only the ships nearby can receive them. Shorter reach puts the same shadow map on less space,
        /// so shadows get sharper as well as cheaper. Zero means leave the setting alone.
        /// </summary>
        public static float ShadowReach(float heightAboveGround, float farthestShipEdge, float current)
        {
            if (!(heightAboveGround > 25000f) || farthestShipEdge <= 0) return 0;
            var want = Math.Max(150f, farthestShipEdge * 1.15f);
            return want < current * 0.9f ? want : 0;
        }
    }

    /// <summary>Compares two settings fairly by switching between them many times, so a changing scene affects both alike.</summary>
    public sealed class AbTest
    {
        public const int Rounds = 10; public const float Settle = 0.6f, Window = 2f;
        readonly List<float>[] _ms = { new List<float>(), new List<float>() }; readonly List<float> _frames = new List<float>();
        int _step; float _t;
        public bool Done { get { return _step >= Rounds * 2; } }
        public float Progress { get { return Math.Min(1f, (_step + _t / (Settle + Window)) / (Rounds * 2)); } }
        /// <summary>Order is off-on-on-off so a slow drift cancels out.</summary>
        public bool On { get { var k = _step % 4; return k == 1 || k == 2; } }

        public void Frame(float seconds)
        {
            if (Done || !(seconds > 0)) return;
            _t += seconds;
            if (_t > Settle) _frames.Add(seconds * 1000f);
            if (_t < Settle + Window) return;
            if (_frames.Count > 0) { var s = 0f; foreach (var f in _frames) s += f; _ms[On ? 1 : 0].Add(s / _frames.Count); }
            _frames.Clear(); _t = 0; _step++;
        }
        static float Median(List<float> l) { if (l.Count == 0) return 0; var s = new List<float>(l); s.Sort(); return s.Count % 2 == 1 ? s[s.Count / 2] : (s[s.Count / 2 - 1] + s[s.Count / 2]) / 2; }
        public float FpsOff { get { var m = Median(_ms[0]); return m > 0 ? 1000f / m : 0; } }
        public float FpsOn { get { var m = Median(_ms[1]); return m > 0 ? 1000f / m : 0; } }
        public float GainPercent { get { return FpsOff > 0 ? (FpsOn / FpsOff - 1) * 100 : 0; } }
        /// <summary>How much the measurement itself wobbles; a smaller difference than this means nothing.</summary>
        public float NoisePercent { get { float n = 0; foreach (var l in _ms) { var m = Median(l); if (m <= 0) continue; var d = new List<float>(); foreach (var x in l) d.Add(Math.Abs(x - m)); n = Math.Max(n, Median(d) / m * 100); } return Math.Max(1f, n * 1.5f); } }
    }
}
