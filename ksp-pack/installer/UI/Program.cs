using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using OrbitalInstaller.Engine;

[assembly: AssemblyTitle("Orbital Coop installer")]
[assembly: AssemblyProduct("Orbital Coop")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace OrbitalInstaller.UI
{
    static class Program
    {
        static Stream Res(string name) { return Assembly.GetExecutingAssembly().GetManifestResourceStream(name); }

        [STAThread]
        static int Main(string[] args)
        {
            bool first;
            using (new Mutex(true, "OrbitalCoopInstaller", out first))
            {
                Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
                if (!first && Array.IndexOf(args, "--preview") < 0) { MessageBox.Show("The installer is already open.", "Orbital Coop"); return 1; }
                Application.ThreadException += (s, e) => MessageBox.Show("Something went wrong: " + e.Exception.Message, "Orbital Coop");
                byte[] plugin; string json;
                using (var m = new MemoryStream()) using (var r = Res("plugin.dll")) { r.CopyTo(m); plugin = m.ToArray(); }
                using (var r = new StreamReader(Res("lock.json"), Encoding.UTF8)) json = r.ReadToEnd();
                // The pack id covers our own plugin too, so two players can only share a build when that matches as well.
                var pack = Pack.Load(json, Files.Crc(0, plugin, plugin.Length).ToString("x8"));
                var root = args.Length > 0 && Directory.Exists(args[0]) ? args[0] : null;
                var form = new MainForm(pack, plugin, () => Res("server.zip"), root);
                var p = Array.IndexOf(args, "--preview"); if (p >= 0 && p + 1 < args.Length) form.Shown += (s, e) => form.Preview(args[p + 1]);
                Application.Run(form);
            }
            return 0;
        }
    }

    static class Memory
    {
        [StructLayout(LayoutKind.Sequential)] sealed class Status { public uint Length = 64, Load; public ulong Total, Free, a, b, c, d, e; }
        [DllImport("kernel32.dll")] static extern bool GlobalMemoryStatusEx([In, Out] Status s);
        public static int TotalGb { get { try { var s = new Status(); return GlobalMemoryStatusEx(s) ? (int)Math.Round(s.Total / 1073741824.0) : 0; } catch (Exception e) when (e is DllNotFoundException || e is EntryPointNotFoundException) { return 0; } } }
    }

    /// <summary>Keeps the PC awake during a long download.</summary>
    static class NoSleep
    {
        [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint f);
        public static void On() { Set(0x80000001); }
        public static void Off() { Set(0x80000000); }
        static void Set(uint f) { try { SetThreadExecutionState(f); } catch (Exception e) when (e is DllNotFoundException || e is EntryPointNotFoundException) { } }
    }

    static class Firewall
    {
        const string Rule = "Orbital Coop server";
        /// <summary>Adds one inbound UDP rule for our server program only. Returns a note when it could not.</summary>
        public static string Allow(string exe)
        {
            const string sorry = "The firewall rule was not added. If you host and friends cannot connect, allow the server when Windows asks.";
            if (exe.IndexOfAny(new[] { '"', '%', '&', '^' }) >= 0) return sorry;
            var netsh = Path.Combine(Environment.SystemDirectory, "netsh.exe");
            var cmd = "/s /c \"\"" + netsh + "\" advfirewall firewall delete rule name=\"" + Rule + "\" >nul & \"" + netsh + "\" advfirewall firewall add rule name=\"" + Rule + "\" dir=in action=allow protocol=UDP profile=any enable=yes program=\"" + exe + "\"\"";
            try
            {
                using (var p = Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"), cmd) { Verb = "runas", UseShellExecute = true, WindowStyle = ProcessWindowStyle.Hidden }))
                    return p.WaitForExit(30000) && p.ExitCode == 0 ? "" : sorry;
            }
            catch (Exception) { return sorry; }     // the person said no, or policy forbids it
        }
    }
}
