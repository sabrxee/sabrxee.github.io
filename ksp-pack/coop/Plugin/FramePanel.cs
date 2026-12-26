using System;
using System.IO;
using KSP.UI.Screens;
using OrbitalCoop.Core;
using UnityEngine;

namespace OrbitalCoop
{
    /// <summary>In flight: the frame rate, the two switches, and an honest before-and-after measurement on this very computer.</summary>
    [KSPAddon(KSPAddon.Startup.Flight, false)]
    public sealed class FramePanel : MonoBehaviour
    {
        Panel _panel; ApplicationLauncherButton _button; Texture2D _icon; bool _open; AbTest _test; string _result = ""; Color _color = Theme.Dim;
        int _frames, _vsync, _cap; float _since, _fps;

        void Start()
        {
            _panel = new Panel(76022, "frames", 340, Game.Locks("CAMERACONTROLS")); _since = Time.realtimeSinceStartup;
            _result = Prefs.Get("lastMeasure", "");
            GameEvents.onGUIApplicationLauncherReady.Add(AddButton); AddButton();
        }
        void OnDestroy()
        {
            GameEvents.onGUIApplicationLauncherReady.Remove(AddButton); Stop();
            if (_button != null && ApplicationLauncher.Instance != null) ApplicationLauncher.Instance.RemoveModApplication(_button);
            if (_panel != null) _panel.Release();
            if (_icon != null) Destroy(_icon);
        }

        void AddButton()
        {
            if (_button != null || ApplicationLauncher.Instance == null) return;
            if (_icon == null)
            {
                _icon = new Texture2D(38, 38, TextureFormat.ARGB32, false); var px = new Color[38 * 38];
                for (var i = 0; i < px.Length; i++) { int x = i % 38, y = i / 38; var bar = x >= 8 && x < 14 ? 12 : x >= 16 && x < 22 ? 20 : x >= 24 && x < 30 ? 29 : 0; px[i] = y >= 7 && y < bar ? Theme.Accent : new Color(0, 0, 0, 0); }
                _icon.SetPixels(px); _icon.Apply();
            }
            _button = ApplicationLauncher.Instance.AddModApplication(Toggle, Toggle, null, null, null, null, Game.Named<ApplicationLauncher.AppScenes>("FLIGHT"), _icon);
        }
        void Toggle() { _open = !_open; if (!_open) _panel.Release(); }

        void Update()
        {
            _frames++; var t = Time.realtimeSinceStartup - _since;
            if (t >= 0.5f) { _fps = _frames / t; _frames = 0; _since = Time.realtimeSinceStartup; }
            if (_test == null) return;
            var draw = SmartDraw.Current;
            if (draw == null || draw.Trouble != null || !Application.isFocused) { Stop(); Tell("Stopped. Keep the game in front while it measures.", Theme.Dim); return; }
            _test.Frame(Time.unscaledDeltaTime);
            if (!_test.Done) { draw.Forced = _test.On; return; }
            var a = _test; Stop();
            var numbers = a.FpsOff.ToString("0.0") + " to " + a.FpsOn.ToString("0.0") + " FPS";
            if (Math.Abs(a.GainPercent) <= a.NoisePercent) Tell("No clear difference here (" + numbers + ").", Theme.Dim);
            else Tell(numbers + (a.GainPercent > 0 ? ", " + a.GainPercent.ToString("0") + "% faster." : ", " + (-a.GainPercent).ToString("0") + "% slower. Turn it off for this ship."), a.GainPercent > 0 ? Theme.Good : Theme.Bad);
            try { File.AppendAllText(Path.Combine(Game.Data, "measurements.txt"), DateTime.Now.ToString("s") + "  smart drawing off " + a.FpsOff.ToString("0.00") + " fps, on " + a.FpsOn.ToString("0.00") + " fps, uncertainty " + a.NoisePercent.ToString("0.0") + "%, " + draw.Skipped + " of " + draw.Total + " parts skipped" + Environment.NewLine); }
            catch (Exception e) { Game.Error("saving the measurement", e); }
        }
        void Tell(string s, Color c) { _result = s; _color = c; Prefs.Set("lastMeasure", s); Game.Log("measurement: " + s); }

        void Begin()
        {
            _test = new AbTest(); _vsync = QualitySettings.vSyncCount; _cap = Application.targetFrameRate;
            QualitySettings.vSyncCount = 0; Application.targetFrameRate = -1;       // a cap would hide any gain
        }
        void Stop()
        {
            if (_test == null) return;
            _test = null; QualitySettings.vSyncCount = _vsync; Application.targetFrameRate = _cap;
            if (SmartDraw.Current != null) SmartDraw.Current.Forced = null;
        }

        void OnGUI() { if (_open && _panel != null) _panel.Draw(new Vector2(0.75f, 0.3f), Window); }

        void Window(int id)
        {
            GUILayout.BeginHorizontal(); GUILayout.Label("Frame rate", Theme.Title); GUILayout.FlexibleSpace(); GUILayout.Label(_fps.ToString("0") + " FPS", Theme.Title); GUILayout.EndHorizontal();
            GUILayout.Space(10);
            var draw = SmartDraw.Current;
            if (draw != null && draw.Trouble != null) Theme.Label("Smart drawing is off: " + draw.Trouble + ".", Theme.Small, Theme.Bad);
            else Switch("Smart drawing", _test != null ? "Measuring" : draw != null && draw.Total > 0 ? "Skipping " + draw.Skipped + " of " + draw.Total + " parts you cannot see." : "Skips parts you cannot see.", "smartDraw", 1);
            GUILayout.Space(8);
            Switch("Lower quality when slow", "Trims shadows and detail to hold 60 FPS.", "fpsGuard", 0);
            GUILayout.Space(12);
            if (_test != null) GUILayout.Label("Measuring, " + (_test.Progress * 100).ToString("0") + "%. Leave the camera still.", Theme.Body);
            else
            {
                if (Theme.Btn("Measure the difference", Theme.Primary, draw != null && draw.Trouble == null)) Begin();
                GUILayout.Space(6); if (_result != "") Theme.Label(_result, Theme.Small, _color); else GUILayout.Label("Takes just under a minute.", Theme.Small);
            }
            GUI.DragWindow();
        }

        void Switch(string name, string what, string key, int fallback)
        {
            var on = Prefs.Get(key, fallback) == 1;
            GUILayout.BeginHorizontal(); GUILayout.BeginVertical(); GUILayout.Label(name, Theme.Body); GUILayout.Label(what, Theme.Small); GUILayout.EndVertical(); GUILayout.Space(10);
            if (Theme.Btn(on ? "On" : "Off", Theme.Button, _test == null, GUILayout.Width(64))) Prefs.Set(key, on ? 0 : 1);
            GUILayout.EndHorizontal();
        }
    }
}
