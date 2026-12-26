using System;
using System.Collections.Generic;
using System.Linq;
using OrbitalCoop.Core;

static class CullTests
{
    static void Check(bool ok, string what) { if (!ok) throw new Exception(what); }
    static CullPart P(float x, float y, float z, float r, bool shielded = false, Shell s = Shell.None) { var b = Box.Empty; b.Add(x - r, y - r, z - r); b.Add(x + r, y + r, z + r); return new CullPart { Box = b, Shielded = shielded, Shell = s }; }
    static void Go(List<CullPart> l, float dist, float x = 0) { Culling.Decide(l, x, 0, dist, 60, 1080); }

    public static void Add(Dictionary<string, Action> t)
    {
        t["fairing cargo is skipped, and back the moment it opens"] = () =>
        {
            var l = new List<CullPart> { P(0, -5, 0, 1, false, Shell.Fairing), P(0, 0, 0, 1, true), P(0, 2, 0, .5f, true), P(0, -8, 0, 1) };
            Go(l, 30); Check(l.Select(p => p.Hidden).SequenceEqual(new[] { false, true, true, false }), "wrong parts");
            l[0].Shell = Shell.None; Go(l, 30); Check(l.All(p => !p.Hidden), "still hidden after opening"); l[0].Shell = Shell.Fairing; l.Add(P(30, 0, 0, 1, false, Shell.Unknown)); Go(l, 30); Check(l.All(p => !p.Hidden), "guessed with an unknown shield aboard");
        };
        t["cargo bays: only what is fully inside a sealed one"] = () =>
        {
            var l = new List<CullPart> { P(0, 0, 0, 2, false, Shell.Bay), P(0, 0, 0, 1, true), P(0, 1.8f, 0, 1, true), P(3, 0, 0, .5f), P(20, 0, 0, 2, false, Shell.LeakyBay), P(20, 0, 0, 1, true) };
            Go(l, 40); Check(l.Select(p => p.Hidden).SequenceEqual(new[] { false, true, false, false, false, false }), string.Join(",", l.Select(p => p.Hidden)));
        };
        t["a camera inside sees everything"] = () => { var l = new List<CullPart> { P(0, 0, 0, 5, false, Shell.Bay), P(0, 0, 0, 1, true), P(50, 0, 0, 1, false, Shell.Fairing), P(50, 5, 0, 2, true) }; Culling.Decide(l, 0, 0, 3, 60, 1080); Check(!l[1].Hidden && l[3].Hidden, "bay"); Culling.Decide(l, 50, 5, 1, 60, 1080); Check(l[1].Hidden && !l[3].Hidden, "fairing"); };
        t["nothing that covers a pixel is ever hidden"] = () =>
        {
            var r = new Random(1);
            for (var i = 0; i < 200000; i++)
            {
                var size = (float)Math.Pow(10, r.NextDouble() * 4 - 2); var d = (float)Math.Pow(10, r.NextDouble() * 5 - .5); var fov = 10 + (float)r.NextDouble() * 80; var h = new[] { 720, 1080, 2160 }[r.Next(3)];
                var l = new List<CullPart> { P(0, 0, 0, size) }; l[0].Tiny = r.Next(2) == 0; l[0].NoShadow = r.Next(2) == 0; Culling.Decide(l, 0, 0, d, fov, h);
                // exact size on screen of the sphere around the part, from its nearest side
                var rad = l[0].Box.Radius; var near = Math.Max(.01, d - rad); var px = 2 * rad / near * h / (2 * Math.Tan(fov * Math.PI / 360));
                if (px >= 1.2f) Check(!l[0].Hidden, "hid " + px + " px"); if (px >= 4.5) Check(!l[0].NoShadow, "no shadow at " + px); if (px < .8) Check(l[0].Hidden, "drew " + px);
            }
        };
        t["no flicker at the edge"] = () => { var l = new List<CullPart> { P(0, 0, 0, .1f) }; var flips = 0; var was = false; var r = new Random(2); var edge = 2 * l[0].Box.Radius * 1080 / (2 * Math.Tan(Math.PI / 6)) / 1.0; for (var i = 0; i < 5000; i++) { Go(l, (float)(edge * (1 + (r.NextDouble() - .5) * .3))); if (l[0].Hidden != was) { flips++; was = !was; } } Check(flips <= 1, flips + " flips"); };
        t["odd input draws the part"] = () => { var l = new List<CullPart> { new CullPart { Box = Box.Empty, Shielded = true }, P(0, 0, 0, 1) }; Culling.Decide(l, float.NaN, 0, 0, 60, 1080); Check(!l[0].Hidden && !l[1].Hidden, "NaN camera"); Go(l, 5); Culling.Decide(l, 0, 0, 5, 0, 1080); Check(!l[1].Hidden, "zero fov"); };
        t["shadow reach shrinks only high above the ground"] = () => { Check(Culling.ShadowReach(500, 40, 10000) == 0 && Culling.ShadowReach(float.NaN, 40, 10000) == 0, "low"); var s = Culling.ShadowReach(300000, 40, 10000); Check(s == 150, "" + s); Check(Culling.ShadowReach(300000, 2000, 10000) >= 2000, "cuts a ship off"); Check(Culling.ShadowReach(300000, 40, 100) == 0, "never raises"); };
        t["the measurement finds a real gain and ignores drift and noise"] = () =>
        {
            foreach (var gain in new[] { 0f, .3f, -.2f })
            {
                var a = new AbTest(); var r = new Random(3); var time = 0f; while (!a.Done) { var ms = 25f * (1 + time / 200) * (1 + (float)(r.NextDouble() - .5) * .2f); if (a.On) ms /= 1 + gain; if (r.Next(200) == 0) ms += 80; a.Frame(ms / 1000); time += ms / 1000; }
                Check(Math.Abs(a.GainPercent - gain * 100) < 4, "said " + a.GainPercent + " for " + gain * 100); if (gain == 0) Check(Math.Abs(a.GainPercent) < a.NoisePercent + 2, "false gain " + a.GainPercent + " noise " + a.NoisePercent);
            }
        };
    }
}
