using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using OrbitalInstaller.Engine;
using Graphics = OrbitalInstaller.Engine.Graphics;

namespace OrbitalInstaller.UI
{
    sealed class MainForm : Form
    {
        readonly Pack _pack; readonly byte[] _plugin; readonly Func<Stream> _server;
        readonly Panel _home = Page(), _work = Page(), _end = Page();
        readonly System.Windows.Forms.Timer _tick = new System.Windows.Forms.Timer { Interval = 150 };
        Label _path, _state, _step, _percent, _detail, _speed, _endTitle, _endText, _title; Btn _go, _browse, _restore, _repair, _cancel, _endMain, _endSecond; Bar _bar; CheckBox _firewall; Choice[] _look;
        string _root; Installer _run; CancellationTokenSource _stop; bool _busy; readonly Queue<KeyValuePair<DateTime, long>> _seen = new Queue<KeyValuePair<DateTime, long>>();

        static Panel Page() { return new Panel { Location = new Point(0, 96), Size = new Size(760, 464), BackColor = Look.Bg, Visible = false }; }

        public MainForm(Pack pack, byte[] plugin, Func<Stream> server, string root)
        {
            _pack = pack; _plugin = plugin; _server = server;
            Text = "Orbital Coop"; ClientSize = new Size(760, 560); FormBorderStyle = FormBorderStyle.FixedSingle; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen; BackColor = Look.Bg; ForeColor = Look.Text; Font = Look.Font(14); DoubleBuffered = true;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { /* only decoration */ }
            _title = Lab(this, "Orbital Coop", 32, 24, 500, 34, 26, Look.Text, true);
            var groups = pack.Mods.GroupBy(m => m.Group).ToDictionary(g => g.Key, g => g.Count());
            Lab(this, "The real Solar System, thousands of new parts, and building together with a friend", 33, 60, 690, 22, 14, Look.Dim, false);
            Controls.AddRange(new Control[] { _home, _work, _end });
            BuildHome(); BuildWork(); BuildEnd();
            _tick.Tick += (s, e) => Tick();
            var found = root != null ? new List<string> { root } : Game.Find();
            Use(found.FirstOrDefault(f => Game.Problem(f) == null) ?? found.FirstOrDefault());
            Show(_home);
            var k = Look.Scale(this); if (k > 1.01f) { Scale(new SizeF(k, k)); ScaleFonts(this, k); }
        }

        static void ScaleFonts(Control c, float k) { foreach (Control x in c.Controls) { if (!(x is Choice) && !(x is Panel)) x.Font = new Font(x.Font.FontFamily, x.Font.Size * k, x.Font.Style, GraphicsUnit.Pixel); ScaleFonts(x, k); } }

        static Label Lab(Control on, string text, int x, int y, int w, int h, float px, Color color, bool bold)
        {
            var l = new Label { Text = text, Location = new Point(x, y), Size = new Size(w, h), Font = Look.Font(px, bold), ForeColor = color, BackColor = on is CardPanel ? Look.Card : Look.Bg, UseMnemonic = false };
            on.Controls.Add(l); return l;
        }
        static Btn Button(Control on, string text, int x, int y, int w, int h, bool primary, Action click) { var b = new Btn { Text = text, Location = new Point(x, y), Size = new Size(w, h), Primary = primary }; b.Click += (s, e) => click(); on.Controls.Add(b); return b; }

        void Show(Panel p) { foreach (var x in new[] { _home, _work, _end }) x.Visible = x == p; AcceptButton = p == _home ? _go : p == _end ? _endMain : null; }

        // ------------------------------------------------------------------ first page

        void BuildHome()
        {
            var card = new CardPanel { Location = new Point(32, 8), Size = new Size(696, 92) }; _home.Controls.Add(card);
            Lab(card, "Your game", 18, 13, 300, 18, 12.5f, Look.Dim, false);
            _path = Lab(card, "", 18, 33, 530, 22, 15, Look.Text, true); _path.AutoEllipsis = true;
            _state = Lab(card, "", 18, 59, 530, 20, 13, Look.Dim, false); _state.AutoEllipsis = true;
            _browse = Button(card, "Change", 572, 27, 106, 38, false, Browse);

            Lab(_home, "Graphics", 32, 116, 300, 20, 13, Look.Dim, false);
            var notes = new[] { "Highest frame rate", "Good looks, good speed", "For a strong graphics card" };
            _look = new Choice[3];
            for (var i = 0; i < 3; i++) { _look[i] = new Choice { Text = Graphics.Names[i], Note = notes[i], Location = new Point(32 + i * 236, 140), Size = new Size(224, 64), Checked = i == 1 }; _home.Controls.Add(_look[i]); }

            _firewall = new CheckBox { Text = "Let friends connect through Windows Firewall when I host (Windows asks once)", Location = new Point(33, 220), Size = new Size(690, 24), Checked = true, Font = Look.Font(14), ForeColor = Look.Text, BackColor = Look.Bg, FlatStyle = FlatStyle.Flat }; _home.Controls.Add(_firewall);
            var gb = (_pack.DownloadSize / 1e9).ToString("0.0");
            Lab(_home, _pack.Mods.Count + " mods, " + gb + " GB to download. Your current mods, saves and settings move to a backup first. Nothing is deleted, and you can bring it all back from here.", 32, 258, 690, 44, 14, Look.Dim, false);
            _go = Button(_home, "Install", 32, 316, 696, 54, true, Install); _go.Font = Look.Font(18, true);
            _repair = Button(_home, "Check and repair", 32, 384, 226, 40, false, Repair);
            _restore = Button(_home, "Bring back my old mods", 270, 384, 226, 40, false, Restore);
            Button(_home, "See the mod list", 508, 384, 220, 40, false, ShowList);
        }

        void Use(string root)
        {
            _root = root;
            var problem = root == null ? "Kerbal Space Program was not found. Choose the folder that contains KSP_x64.exe." : Game.Problem(root);
            _path.Text = root ?? "Not found yet";
            var i = problem == null ? Make(CancellationToken.None) : null;
            var installed = i == null ? null : i.InstalledId;
            if (problem == null && i.Interrupted) try { i.Recover(); installed = i.InstalledId; } catch (Exception e) { problem = "The last install was interrupted and could not be undone: " + e.Message; }
            var space = problem == null && installed != _pack.Id ? i.CheckSpace() : null;
            _state.Text = problem ?? space ?? (installed == _pack.Id ? "The pack is installed and up to date" : installed != null ? "An older version of the pack is installed" : "Version 1.12.5, ready to install" + Dlc(root));
            _state.ForeColor = problem != null || space != null ? Look.Warn : Look.Good;
            _go.Enabled = problem == null && space == null;
            _go.Text = installed == _pack.Id ? "Play" : installed != null ? "Update" : "Install";
            _repair.Enabled = problem == null && installed == _pack.Id;
            _restore.Enabled = problem == null && i.HasBackup;
            foreach (var c in _look) c.Enabled = true;
        }
        static string Dlc(string root) { var a = Game.HasDlc(root, "MakingHistory"); var b = Game.HasDlc(root, "Serenity"); return a && b ? " (both expansions found)" : a ? " (Making History found)" : b ? " (Breaking Ground found)" : ""; }

        void Browse()
        {
            using (var d = new OpenFileDialog { Title = "Choose KSP_x64.exe", Filter = "Kerbal Space Program|KSP_x64.exe", CheckFileExists = true })
            {
                if (_root != null && Directory.Exists(_root)) d.InitialDirectory = _root;
                if (d.ShowDialog(this) == DialogResult.OK) Use(Path.GetDirectoryName(d.FileName));
            }
        }

        void ShowList()
        {
            using (var f = new Form { Text = "What is in the pack", ClientSize = new Size(Width - 60, Height - 60), StartPosition = FormStartPosition.CenterParent, BackColor = Look.Bg, ShowIcon = false, MinimizeBox = false, MaximizeBox = false, FormBorderStyle = FormBorderStyle.FixedDialog })
            {
                var t = new RichTextBox { Dock = DockStyle.Fill, ReadOnly = true, BorderStyle = BorderStyle.None, BackColor = Look.Bg, ForeColor = Look.Text, Font = new Font(Font.FontFamily, 14 * Look.Scale(this), GraphicsUnit.Pixel), DetectUrls = false, TabStop = false };
                var pad = new Panel { Dock = DockStyle.Fill, Padding = new Padding(24, 18, 8, 18), BackColor = Look.Bg }; pad.Controls.Add(t); f.Controls.Add(pad);
                foreach (var g in _pack.Mods.GroupBy(m => m.Group).OrderBy(g => g.Key == "Libraries").ThenBy(g => g.Key))
                {
                    t.SelectionColor = Look.Hot; t.AppendText((t.TextLength > 0 ? "\n" : "") + g.Key + "\n");
                    foreach (var m in g) { t.SelectionColor = Look.Text; t.AppendText(m.Name); t.SelectionColor = Look.Dim; t.AppendText("  " + m.Version.Split(':').Last() + "  (" + m.License + ")\n"); }
                }
                t.Select(0, 0);
                f.ShowDialog(this);
            }
        }

        // ------------------------------------------------------------------ working

        void BuildWork()
        {
            _step = Lab(_work, "", 32, 96, 560, 34, 22, Look.Text, true);
            _percent = Lab(_work, "", 608, 96, 120, 34, 22, Look.Text, true); _percent.TextAlign = ContentAlignment.TopRight;
            _bar = new Bar { Location = new Point(32, 142), Size = new Size(696, 16) }; _work.Controls.Add(_bar);
            _detail = Lab(_work, "", 32, 172, 696, 22, 14, Look.Dim, false); _detail.AutoEllipsis = true;
            _speed = Lab(_work, "", 32, 198, 696, 22, 14, Look.Dim, false);
            Lab(_work, "You can stop at any time. Downloads continue where they left off, and your game stays as it is until the very last step.", 32, 246, 696, 44, 14, Look.Dim, false);
            _cancel = Button(_work, "Stop", 32, 316, 160, 42, false, () => { _cancel.Enabled = false; _cancel.Text = "Stopping"; _stop.Cancel(); });
        }

        Installer Make(CancellationToken c) { return new Installer(_root, _pack, _plugin, _server, c); }

        bool Ready()
        {
            var why = Game.Problem(_root) ?? (Game.Running() ? "Close Kerbal Space Program first, then try again." : null);
            if (why == null && !Game.CanWrite(_root))
            {
                if (MessageBox.Show(this, "Windows does not let this program change the game folder. Restart it as administrator?", Text, MessageBoxButtons.OKCancel) == DialogResult.OK)
                    try { Process.Start(new ProcessStartInfo(Application.ExecutablePath, "\"" + _root.TrimEnd('\\') + "\"") { Verb = "runas", UseShellExecute = true }); Close(); } catch (System.ComponentModel.Win32Exception) { /* they said no */ }
                return false;
            }
            if (why != null) MessageBox.Show(this, why, Text);
            return why == null;
        }

        void Install()
        {
            if (Make(CancellationToken.None).InstalledId == _pack.Id) { Play(); return; }
            if (!Ready()) return;
            var preset = Array.FindIndex(_look, c => c.Checked); var wall = _firewall.Checked;
            var ram = Memory.TotalGb;
            if (ram > 0 && ram < 15 && MessageBox.Show(this, "This PC has " + ram + " GB of memory. The pack wants 16 GB or more and may crash while loading. Install anyway?", Text, MessageBoxButtons.YesNo) != DialogResult.Yes) return;
            var graphics = false;
            Do(i => { i.Install(); graphics = Graphics.Apply(_root, preset); }, () =>
            {
                var note = wall ? Firewall.Allow(_run.ServerExe) : "Windows Firewall was left alone, so friends may not reach you when you host.";
                Finish("Ready to fly", "The first start takes several minutes while the game prepares " + _pack.Mods.Count + " mods. Later starts are quicker.\n\nOn the main menu, use the Play together window to host or join. Send this same installer to your friend so you both have the same pack."
                    + (graphics ? "" : "\n\nThe game has never been started here, so your graphics choice could not be set yet. Start the game once, then run Check and repair.") + (note == "" ? "" : "\n\n" + note), "Play", Play, "Close", Close);
            });
        }

        void Repair()
        {
            if (!Ready()) return;
            var n = 0; var preset = Array.FindIndex(_look, c => c.Checked);
            Do(i => { n = i.Repair(); Graphics.Apply(_root, preset); }, () => Finish(n == 0 ? "Everything is fine" : "Repaired", (n == 0 ? "Every file is in place and undamaged." : n < 0 ? "The pack was installed again." : n + (n == 1 ? " file was" : " files were") + " missing or damaged and has been put back.") + " Your graphics choice was applied.", "Play", Play, "Back", Home));
        }

        void Restore()
        {
            if (MessageBox.Show(this, "Remove the pack and put your old mods, saves and settings back? Saves you made with the pack are kept for next time.", Text, MessageBoxButtons.OKCancel) != DialogResult.OK || !Ready()) return;
            Do(i => i.Restore(), () => Finish("Your old mods are back", "The game is as it was before the pack. Saves made with the pack are kept in the OrbitalCoop folder and return if you install it again.", "Close", Close, "Back", Home));
        }

        void Do(Action<Installer> work, Action done)
        {
            _stop = new CancellationTokenSource(); _run = Make(_stop.Token); _busy = true; _seen.Clear();
            _cancel.Enabled = true; _cancel.Text = "Stop"; _bar.Value = 0; Show(_work); Tick(); _tick.Start();
            NoSleep.On();
            Task.Factory.StartNew(() => work(_run), CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default).ContinueWith(t =>
            {
                _busy = false; _tick.Stop(); NoSleep.Off();
                var e = t.Exception == null ? null : t.Exception.GetBaseException();
                if (e == null) done();
                else if (e is OperationCanceledException || _stop.IsCancellationRequested) { Home(); }
                else { Log(e); Finish("That did not work", e.Message + "\n\nYour game was not changed by this attempt. What is already downloaded is kept.", "Try again", () => { Home(); }, "Close", Close); }
            }, TaskScheduler.FromCurrentSynchronizationContext());
        }

        void Log(Exception e) { try { var d = Path.Combine(_root, "OrbitalCoop"); Directory.CreateDirectory(d); File.AppendAllText(Path.Combine(d, "installer-log.txt"), DateTime.Now + "\r\n" + e + "\r\n\r\n"); } catch (Exception) { /* nothing more to do */ } }

        void Tick()
        {
            var p = _run.Progress; _step.Text = p.Step; _detail.Text = p.Detail; _bar.Value = p.Fraction; _percent.Text = (int)(p.Fraction * 100) + "%";
            if (_run.Net == null || p.Step != "Downloading mods") { _speed.Text = ""; if (p.Step.StartsWith("Swapping") || p.Step.StartsWith("Cleaning") || p.Step.StartsWith("Restoring")) _cancel.Enabled = false; return; }
            var now = DateTime.UtcNow; var done = _run.Net.Done; _seen.Enqueue(new KeyValuePair<DateTime, long>(now, done)); while (_seen.Count > 1 && (now - _seen.Peek().Key).TotalSeconds > 8) _seen.Dequeue();
            var secs = (now - _seen.Peek().Key).TotalSeconds; var rate = secs < 1 ? 0 : Math.Max(0, (done - _seen.Peek().Value) / secs);
            _speed.Text = (done / 1e9).ToString("0.00") + " of " + (_pack.DownloadSize / 1e9).ToString("0.00") + " GB" + (rate > 1000 ? "   " + (rate / 1e6).ToString("0.0") + " MB/s   " + TimeLeft((_pack.DownloadSize - done) / rate) : "");
        }
        static string TimeLeft(double s) { return s < 60 ? "under a minute left" : s < 5400 ? "about " + Math.Ceiling(s / 60) + " min left" : "about " + (s / 3600).ToString("0.0") + " hours left"; }

        // ------------------------------------------------------------------ last page

        Action _mainAct, _secondAct;
        void BuildEnd()
        {
            _endTitle = Lab(_end, "", 32, 52, 696, 40, 26, Look.Text, true);
            _endText = Lab(_end, "", 32, 104, 696, 200, 15, Look.Dim, false);
            _endMain = Button(_end, "", 32, 316, 336, 54, true, () => _mainAct()); _endMain.Font = Look.Font(18, true);
            _endSecond = Button(_end, "", 380, 316, 348, 54, false, () => _secondAct()); _endSecond.Font = Look.Font(16, true);
        }
        void Finish(string title, string text, string main, Action mainAct, string second, Action secondAct) { _endTitle.Text = title; _endText.Text = text; _endMain.Text = main; _endSecond.Text = second; _mainAct = mainAct; _secondAct = secondAct; Show(_end); _endMain.Focus(); }
        void Home() { Use(_root); Show(_home); }

        void Play()
        {
            try { Process.Start(new ProcessStartInfo(Path.Combine(_root, Game.Exe)) { WorkingDirectory = _root, UseShellExecute = true }); Close(); }
            catch (Exception e) { MessageBox.Show(this, "The game could not be started: " + e.Message, Text); }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (_busy && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                if (_cancel.Enabled && MessageBox.Show(this, "Stop now? Downloads continue where they left off next time.", Text, MessageBoxButtons.YesNo) == DialogResult.Yes) _stop.Cancel();
            }
            base.OnFormClosing(e);
        }

        /// <summary>For screenshots only.</summary>
        internal void Preview(string page)
        {
            if (page == "work") { _run = Make(CancellationToken.None); Show(_work); _step.Text = "Downloading mods"; _percent.Text = "41%"; _bar.Value = .41; _detail.Text = "Bluedog Design Bureau, ReStock, Far Future Technologies"; _speed.Text = "2.53 of 4.33 GB   18.4 MB/s   about 2 min left"; }
            if (page == "end") Finish("Ready to fly", "The first start takes several minutes while the game prepares " + _pack.Mods.Count + " mods. Later starts are quicker.\n\nOn the main menu, use the Play together window to host or join. Send this same installer to your friend so you both have the same pack.", "Play", Play, "Close", Close);
            if (page == "list") ShowList();
        }
    }
}
