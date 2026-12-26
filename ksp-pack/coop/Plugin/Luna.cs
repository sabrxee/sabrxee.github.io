using System;
using System.Reflection;
using LmpClient;
using LmpClient.Events;
using LmpClient.Network;
using LmpClient.Systems.ModApi;
using LmpClient.Systems.SettingsSys;
using LmpCommon.Enums;
using LmpCommon.Message.Data;

namespace OrbitalCoop
{
    /// <summary>Everything we ask of Luna Multiplayer, in one place.</summary>
    static class Luna
    {
        const string Channel = "OrbitalCoop";
        public static event Action<byte[]> Received;
        static bool _hooked;

        public static bool Loaded { get { return MainSystem.Singleton != null; } }
        /// <summary>Luna switches itself off until its first-run notice is accepted.</summary>
        public static bool Ready { get { return Loaded && MainSystem.Singleton.Enabled && SettingsSystem.CurrentSettings.DisclaimerAccepted; } }
        public static bool Offline { get { return MainSystem.NetworkState <= ClientState.Disconnected; } }
        public static bool Running { get { return MainSystem.NetworkState == ClientState.Running; } }
        public static string Status { get { return Loaded ? MainSystem.Singleton.Status ?? "" : ""; } }
        public static bool ShowWindows { set { MainSystem.ToolbarShowGui = value; } }

        public static string PlayerName
        {
            get { return SettingsSystem.CurrentSettings.PlayerName ?? ""; }
            set { if (value == PlayerName) return; SettingsSystem.CurrentSettings.PlayerName = value; SettingsSystem.SaveSettings(); }
        }

        public static void Connect(string host, int port, string password)
        {
            MatchTerrain();
            NetworkConnection.ConnectToServer(host, port, password ?? "");
        }

        public static void Disconnect() { NetworkConnection.Disconnect("Left the game"); }

        public static void Hook()
        {
            if (_hooked || ModApiEvent.onModMessageReceived == null) return;
            ModApiEvent.onModMessageReceived.Add(Ear.OnMessage);
            _hooked = true;
        }

        /// <summary>The game's events read the name of the object behind every handler, so a static method crashes them.</summary>
        sealed class Listener { public void OnMessage(string mod, byte[] data) { if (mod == Channel && Received != null) Received(data); } }
        static readonly Listener Ear = new Listener();

        /// <summary>Luna Compat starts only when Luna is already on. Otherwise it logs an error a hundred times a second until the next start of the game.</summary>
        public static void QuietBrokenCompat()
        {
            if (!Loaded || Ready) return;
            foreach (var m in UnityEngine.Object.FindObjectsOfType<UnityEngine.MonoBehaviour>())
                if (m.GetType().FullName == "LunaCompat.LunaCompat") { m.enabled = false; Game.Log("Luna Compat waits for the next start of the game"); }
        }

        /// <summary>
        /// Luna's own SendModMessage leaves the Reliable flag off, so anything sent through it may silently vanish.
        /// Building needs every message, so make the same message with the flag on.
        /// </summary>
        public static void Send(byte[] data)
        {
            if (!Running) return;
            var m = NetworkMain.CliMsgFactory.CreateNewMessageData<ModMsgData>();
            m.ModName = Channel; m.Relay = true; m.Reliable = true; m.Data = data; m.NumBytes = data.Length;
            ModApiSystem.Singleton.MessageSender.SendMessage(m);
        }

        /// <summary>Luna refuses players whose terrain detail differs from the server's, so use the pack's setting: High.</summary>
        static void MatchTerrain()
        {
            const int high = 2;
            var list = PQSCache.PresetList;
            if (list == null || list.presetIndex == high) return;
            var set = list.GetType().GetMethod("SetPreset", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(int) }, null);
            if (set != null) set.Invoke(list, new object[] { high });
            else { list.preset = "High"; list.presetIndex = high; }
            Game.Log("terrain detail set to High to match the server");
        }
    }
}
