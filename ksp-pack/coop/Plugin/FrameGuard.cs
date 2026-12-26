using System;
using UnityEngine;

namespace OrbitalCoop
{
    /// <summary>
    /// Holds the frame rate by trimming what costs most and shows least, one step at a time, and gives it back when there is room.
    /// Off unless the player asks for it: SmartDraw is what runs by default, and it costs no quality. Complements FPS Throttle (which stops scripts nobody is looking at) by covering shadows, lights and model detail.
    /// </summary>
    [KSPAddon(KSPAddon.Startup.Instantly, true)]
    public sealed class FrameGuard : MonoBehaviour
    {
        const float Target = 60f, Look = 2f;
        const int Top = 4;
        static readonly float[] ShadowReach = { 1f, 0.7f, 0.5f, 0.35f, 0.2f }, Detail = { 1f, 0.9f, 0.75f, 0.6f, 0.5f };
        static readonly int[] Lights = { 99, 8, 6, 4, 2 }, Cascades = { 4, 4, 2, 2, 1 };

        int _level, _frames, _slow, _fast, _patience = 5; float _since, _rested; bool _have;
        float _distance, _bias; int _lights, _cascades;

        void Awake() { DontDestroyOnLoad(this); }
        void Start() { GameEvents.onGameSceneLoadRequested.Add(Leaving); }
        void OnDestroy() { GameEvents.onGameSceneLoadRequested.Remove(Leaving); Restore(); }
        void Leaving(GameScenes to) { Restore(); }

        void Restore()
        {
            if (_have) { QualitySettings.shadowDistance = _distance; QualitySettings.lodBias = _bias; QualitySettings.pixelLightCount = _lights; QualitySettings.shadowCascades = _cascades; }
            _have = false; _level = _slow = _fast = _frames = 0; _patience = 5; _since = _rested = Time.realtimeSinceStartup;
        }

        void Update()
        {
            if (!Application.runInBackground && Luna.Loaded && Luna.Running) Application.runInBackground = true;     // switching windows must not freeze a friend's game
            if (!HighLogic.LoadedSceneIsFlight || !Application.isFocused) { _frames = 0; _since = Time.realtimeSinceStartup; return; }
            _frames++;
            var t = Time.realtimeSinceStartup - _since;
            if (t < Look) return;
            var fps = _frames / t; _frames = 0; _since = Time.realtimeSinceStartup;
            if (Prefs.Get("fpsGuard", 0) == 0) { if (_have) Restore(); return; }
            if (Time.realtimeSinceStartup - _rested < 10f) return;          // let a new scene settle first

            // A frame limit below the target means the cap is the goal, not 60.
            var goal = Target;
            if (Application.targetFrameRate > 0) goal = Mathf.Min(goal, Application.targetFrameRate);
            if (QualitySettings.vSyncCount > 1) goal = Mathf.Min(goal, 60f / QualitySettings.vSyncCount);
            _slow = fps < goal * 0.85f ? _slow + 1 : 0;
            _fast = fps > goal * 0.97f ? _fast + 1 : 0;
            if (_slow >= 2 && _level < Top) { Set(_level + 1); _patience = Math.Min(_patience * 2, 60); }     // each relapse makes the next recovery wait longer
            else if (_fast >= _patience && _level > 0) Set(_level - 1);
        }

        void Set(int level)
        {
            if (!_have) { _distance = QualitySettings.shadowDistance; _bias = QualitySettings.lodBias; _lights = QualitySettings.pixelLightCount; _cascades = QualitySettings.shadowCascades; _have = true; }
            _level = level; _slow = _fast = 0;
            QualitySettings.shadowDistance = _distance * ShadowReach[level];
            QualitySettings.lodBias = _bias * Detail[level];
            QualitySettings.pixelLightCount = Math.Min(_lights, Lights[level]);
            QualitySettings.shadowCascades = Math.Min(_cascades, Cascades[level]);
            Game.Log("frame rate guard: step " + level + " of " + Top);
        }
    }
}
