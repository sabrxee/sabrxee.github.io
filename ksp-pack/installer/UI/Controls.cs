using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace OrbitalInstaller.UI
{
    /// <summary>Same palette as the in-game windows.</summary>
    static class Look
    {
        public static readonly Color Bg = Color.FromArgb(20, 26, 34), Card = Color.FromArgb(30, 38, 49), Line = Color.FromArgb(51, 64, 82), Accent = Color.FromArgb(47, 125, 246), Hot = Color.FromArgb(76, 146, 255), Down = Color.FromArgb(36, 103, 209),
            Text = Color.FromArgb(233, 238, 245), Dim = Color.FromArgb(154, 168, 186), Good = Color.FromArgb(76, 195, 138), Warn = Color.FromArgb(242, 184, 75), Bad = Color.FromArgb(240, 113, 107);
        static readonly string Face = Pick("Segoe UI", "DejaVu Sans");
        static string Pick(params string[] names) { foreach (var n in names) using (var f = new Font(n, 10)) if (f.Name == n) return n; return FontFamily.GenericSansSerif.Name; }
        /// <summary>Size in pixels at 100% scaling; the form scales it.</summary>
        public static Font Font(float px, bool bold = false) { return new Font(Face, px, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel); }

        public static GraphicsPath Round(RectangleF r, float d)
        {
            var p = new GraphicsPath();
            p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90); p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }
        public static void Tile(Graphics g, Rectangle b, Color fill, Color line, float radius)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (var p = Round(new RectangleF(b.X + 0.5f, b.Y + 0.5f, b.Width - 1.5f, b.Height - 1.5f), radius * 2)) using (var f = new SolidBrush(fill)) using (var l = new Pen(line)) { g.FillPath(f, p); g.DrawPath(l, p); }
        }
        public static float Scale(Control c) { using (var g = c.CreateGraphics()) return g.DpiX / 96f; }
    }

    sealed class Btn : Button
    {
        public bool Primary; bool _over, _down;
        public Btn() { SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true); Cursor = Cursors.Hand; Font = Look.Font(15, true); }
        protected override void OnMouseEnter(EventArgs e) { _over = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _over = _down = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { _down = true; Invalidate(); base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { _down = false; Invalidate(); base.OnMouseUp(e); }
        protected override void OnEnabledChanged(EventArgs e) { Invalidate(); base.OnEnabledChanged(e); }
        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.Clear(Parent == null ? Look.Bg : Parent.BackColor);
            var fill = !Enabled ? Look.Card : Primary ? (_down ? Look.Down : _over ? Look.Hot : Look.Accent) : _down ? Look.Bg : _over ? Look.Line : Look.Card;
            Look.Tile(e.Graphics, ClientRectangle, fill, Focused && ShowFocusCues ? Look.Text : Primary && Enabled ? fill : Look.Line, 7);
            TextRenderer.DrawText(e.Graphics, Text, Font, ClientRectangle, Enabled ? Look.Text : Look.Dim, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
        }
    }

    /// <summary>One of a few choices, shown side by side.</summary>
    sealed class Choice : RadioButton
    {
        public string Note = ""; bool _over;
        public Choice() { SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true); Cursor = Cursors.Hand; AutoSize = false; }
        protected override void OnMouseEnter(EventArgs e) { _over = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _over = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnCheckedChanged(EventArgs e) { Invalidate(); base.OnCheckedChanged(e); }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics; g.Clear(Parent.BackColor); var s = Height / 64f;
            Look.Tile(g, ClientRectangle, Checked ? Color.FromArgb(30, 52, 86) : _over ? Look.Line : Look.Card, Checked || (Focused && ShowFocusCues) ? Look.Accent : Look.Line, 7);
            using (var a = Look.Font(15 * s, true)) TextRenderer.DrawText(g, Text, a, new Rectangle((int)(14 * s), (int)(11 * s), Width - (int)(28 * s), (int)(22 * s)), Look.Text, TextFormatFlags.Left | TextFormatFlags.EndEllipsis);
            using (var b = Look.Font(12.5f * s)) TextRenderer.DrawText(g, Note, b, new Rectangle((int)(14 * s), (int)(34 * s), Width - (int)(20 * s), (int)(20 * s)), Look.Dim, TextFormatFlags.Left | TextFormatFlags.EndEllipsis);
        }
    }

    sealed class Bar : Control
    {
        double _v; public double Value { get { return _v; } set { value = Math.Max(0, Math.Min(1, value)); if (Math.Abs(value - _v) < 0.0005) return; _v = value; Invalidate(); } }
        public Bar() { SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true); AccessibleRole = AccessibleRole.ProgressBar; }
        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.Clear(Parent.BackColor);
            Look.Tile(e.Graphics, ClientRectangle, Look.Card, Look.Line, Height / 2f - 1);
            var w = (int)(Width * _v);
            if (w >= Height) Look.Tile(e.Graphics, new Rectangle(0, 0, w, Height), Look.Accent, Look.Accent, Height / 2f - 1);
        }
    }

    sealed class CardPanel : Panel
    {
        public CardPanel() { DoubleBuffered = true; BackColor = Look.Card; }
        protected override void OnPaint(PaintEventArgs e) { e.Graphics.Clear(Parent.BackColor); Look.Tile(e.Graphics, ClientRectangle, Look.Card, Look.Line, 8); }
    }
}
