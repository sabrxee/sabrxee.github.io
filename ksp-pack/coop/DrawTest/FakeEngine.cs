// Just enough of Unity and KSP to run the real SmartDraw.cs without the game. Touching a destroyed object throws, as in Unity.
using System;
using System.Collections.Generic;
using System.Linq;
namespace UnityEngine.Rendering { public enum ShadowCastingMode { Off, On, TwoSided, ShadowsOnly } }
namespace UnityEngine
{
    using UnityEngine.Rendering;
    public struct Vector3 { public float x, y, z; public Vector3(float a, float b, float c) { x = a; y = b; z = c; } public static Vector3 operator +(Vector3 a, Vector3 b) => new(a.x + b.x, a.y + b.y, a.z + b.z); public static Vector3 operator -(Vector3 a, Vector3 b) => new(a.x - b.x, a.y - b.y, a.z - b.z); }
    public struct Bounds { public Vector3 min, max; }
    public static class Mathf { public static float Max(float a, float b) => Math.Max(a, b); public static float Min(float a, float b) => Math.Min(a, b); public static float Abs(float a) => Math.Abs(a); }
    public static class Time { public static float unscaledTime; }
    public static class QualitySettings { public static float shadowDistance = 5000; }
    public class Object
    {
        public bool Dead; protected void Live() { if (Dead) throw new Exception("MissingReferenceException"); }
        public static bool operator ==(Object a, Object b) => (a is null || a.Dead) ? (b is null || b.Dead) : ReferenceEquals(a, b);
        public static bool operator !=(Object a, Object b) => !(a == b);
        public override bool Equals(object o) => ReferenceEquals(this, o); public override int GetHashCode() => System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(this);
    }
    public class GameObject : Object
    {
        public bool Active = true; public Transform transform; public List<Component> Parts = new();
        public GameObject(Transform parent = null) { transform = Add(new Transform()); transform.P = parent; parent?.Kids.Add(transform); }
        public T Add<T>(T c) where T : Component { c.G = this; Parts.Add(c); return c; }
        public bool activeInHierarchy { get { Live(); for (var t = transform; t is not null; t = t.P) if (!t.G.Active) return false; return true; } }
        public void Destroy() { foreach (var k in transform.Kids.ToArray()) k.G.Destroy(); transform.P?.Kids.Remove(transform); Dead = true; foreach (var c in Parts) c.Dead = true; }
    }
    public class Component : Object
    {
        public GameObject G; public GameObject gameObject { get { Live(); return G; } } public Transform transform { get { Live(); return G.transform; } }
        public T[] GetComponents<T>() { Live(); return G.Parts.OfType<T>().ToArray(); } public T GetComponent<T>() { Live(); return G.Parts.OfType<T>().FirstOrDefault(); }
        public T[] GetComponentsInChildren<T>(bool all) { Live(); var l = new List<T>(); void W(Transform t) { l.AddRange(t.G.Parts.OfType<T>()); foreach (var k in t.Kids) W(k); } W(G.transform); return l.ToArray(); }
    }
    public class MonoBehaviour : Component { }
    public class Transform : Component { public Transform P; public List<Transform> Kids = new(); public Vector3 At; public Transform parent { get { Live(); return P; } } public Vector3 position { get { Live(); return At; } } public Vector3 TransformPoint(Vector3 v) { Live(); return At + v; } public Vector3 InverseTransformPoint(Vector3 v) { Live(); return v - At; } }
    public class Mesh : Object { public Bounds bounds; } public class MeshFilter : Component { public Mesh sharedMesh; } public class Material : Object { public int renderQueue = 2000; }
    public class Renderer : Component { public bool On = true, enabled = true; ShadowCastingMode _s = ShadowCastingMode.On; public bool forceRenderingOff { get => !On; set { Live(); On = !value; } } public ShadowCastingMode shadowCastingMode { get { Live(); return _s; } set { Live(); _s = value; } } public Material sharedMaterial = new(); public Bounds bounds; }
    public class MeshRenderer : Renderer { } public class SkinnedMeshRenderer : Renderer { }
    public class Camera : Component { public float fieldOfView = 60; public int pixelHeight = 1080; }
}
public class KSPAddon : Attribute { public enum Startup { Flight } public KSPAddon(Startup s, bool o) { } }
public class AttachNode { public string id; public Part attachedPart; }
public class Part : UnityEngine.MonoBehaviour { public Vessel vessel; public List<AttachNode> attachNodes = new(); public bool Shielded; public bool ShieldedFromAirstream { get { Live(); return Shielded; } } }
public class Vessel : UnityEngine.MonoBehaviour { public Part rootPart; public List<Part> parts = new(); public float heightFromTerrain = -1; public double altitude = 100; }
public class FlightGlobals { public static List<Vessel> VesselsLoaded = new(); }
public class FlightCamera : UnityEngine.MonoBehaviour { public static FlightCamera fetch; public UnityEngine.Camera mainCamera; }
public class CameraManager : UnityEngine.MonoBehaviour { public enum CameraMode { Flight, Map, IVA } public CameraMode currentCameraMode; public static CameraManager Instance; }
public interface IAirstreamShield { bool ClosedAndLocked(); }
public class ModuleAnimateGeneric : UnityEngine.MonoBehaviour { }
public class ModuleCargoBay : UnityEngine.MonoBehaviour, IAirstreamShield { public bool Shut = true; public bool ClosedAndLocked() { Live(); return Shut; } }
public class ModuleProceduralFairing : UnityEngine.MonoBehaviour, IAirstreamShield { public bool Shut = true; public bool ClosedAndLocked() { Live(); return Shut; } }
namespace OrbitalCoop
{
    static class Game { public static List<string> Errors = new(); public static T Named<T>(string n) where T : struct => Enum.Parse<T>(n); public static void Log(string s) { } public static void Error(string w, Exception e) { Errors.Add(w + " " + e); } }
    static class Prefs { public static Dictionary<string, int> V = new(); public static int Get(string k, int f) => V.TryGetValue(k, out var x) ? x : f; }
}
