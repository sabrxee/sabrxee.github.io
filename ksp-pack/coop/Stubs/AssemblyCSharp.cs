using System;
using System.Collections.Generic;
using UnityEngine;

[AttributeUsage(AttributeTargets.Class)]
public class KSPAddon : Attribute { public enum Startup { Instantly = -2, MainMenu = 2, EditorAny = 6 } public KSPAddon(Startup startup, bool once) { } }
public delegate void Callback();
public class EventData<T> { public delegate void OnEvent(T data); public void Add(OnEvent evt) { } public void Remove(OnEvent evt) { } public void Fire(T data) { } }
public class EventData<T, U> { public delegate void OnEvent(T data0, U data1); public void Add(OnEvent evt) { } public void Remove(OnEvent evt) { } public void Fire(T a, U b) { } }
public class EventVoid { public delegate void OnEvent(); public void Add(OnEvent evt) { } public void Remove(OnEvent evt) { } }
public enum GameScenes { }
public enum EditorScreen { }
public enum EditorFacility { }
public enum ConstructionEventType { }
[Flags] public enum ControlTypes : ulong { }
public enum ScreenMessageStyle { }
public class ScreenMessage { }
public class ScreenMessages : MonoBehaviour { public static ScreenMessage PostScreenMessage(string message, float duration, ScreenMessageStyle style) { return null; } }
public class InputLockManager { public static ControlTypes SetControlLock(ControlTypes locks, string lockID) { return 0; } public static void RemoveControlLock(string lockID) { } }
public class GameEvents
{
    public static EventData<ShipConstruct> onEditorShipModified;
    public static EventData<EditorScreen> onEditorScreenChange;
    public static EventData<Part> onPartActionUIDismiss;
    public static EventData<GameScenes> onGameSceneLoadRequested;
    public static EventVoid onGUIApplicationLauncherReady;
}
public class ConfigNode { public bool Save(string fileFullName) { return false; } }
public class ShipConstruct { public List<Part> parts; public string shipName; public ConfigNode SaveShip() { return null; } }
public class EditorLogicBase : MonoBehaviour { public EditorScreen editorScreen; }
public class EditorLogic : EditorLogicBase
{
    public static EditorLogic fetch; public ShipConstruct ship; public Camera editorCamera;
    public static Part SelectedPart { get { return null; } }
    public static void LoadShipFromFile(string path) { }
    public bool AnyTextFieldHasFocus() { return false; }
}
public class EditorDriver : MonoBehaviour { public static EditorFacility editorFacility; }
public class VABCamera : MonoBehaviour { public float camHdg, camPitch; }
public class SPHCamera : MonoBehaviour { public float camHdg, camPitch; }
public class AvailablePart { public string name, title; }
public class Part : MonoBehaviour
{
    public enum HighlightType { }
    public uint craftID; public Part parent; public List<Part> children, symmetryCounterparts; public AvailablePart partInfo;
    public void SetHighlight(bool active, bool recursive) { } public void SetHighlightColor(Color color) { } public void SetHighlightDefault() { } public void SetHighlightType(HighlightType type) { }
}
public class Mouse : MonoBehaviour { public static Part HoveredPart; }
public class UIPartActionWindow : MonoBehaviour { public Part part { get { return null; } } }
public class UIPartActionController : MonoBehaviour { public static UIPartActionController Instance { get { return null; } } public List<UIPartActionWindow> windows; }
public class HighLogic : MonoBehaviour { public static bool LoadedSceneIsEditor, LoadedSceneIsFlight; public static GameScenes LoadedScene; public static string SaveFolder { get { return null; } } }
public class KSPUtil { public static string ApplicationRootPath { get { return null; } } }
public class GameSettings { public static float UI_SCALE; }
public class PQSCache : MonoBehaviour { public class PQSGlobalPresetList { public string preset; public int presetIndex; } public static PQSGlobalPresetList PresetList; }
namespace KSP.UI.Screens
{
    public class ApplicationLauncherButton : MonoBehaviour { }
    public class ApplicationLauncher : MonoBehaviour
    {
        [Flags] public enum AppScenes { }
        public static ApplicationLauncher Instance { get { return null; } }
        public ApplicationLauncherButton AddModApplication(Callback onTrue, Callback onFalse, Callback onHover, Callback onHoverOut, Callback onEnable, Callback onDisable, AppScenes visibleInScenes, Texture texture) { return null; }
        public void RemoveModApplication(ApplicationLauncherButton button) { }
    }
}
