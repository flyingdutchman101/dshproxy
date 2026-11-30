// DeepSeekProxy (DSHProxy) for Windows: a window and tray icon that run and control the gateway.
//
// The app owns no gateway logic. It starts `node bin/dshproxy.js start` as a
// hidden child process, reads `dshproxy status --json`, and talks to the
// running gateway's local control API for sign-in, accounts and limits. The
// Video workspace reads and writes its models and billing routes only through
// `dshproxy video settings` (see VideoSettings). Built with the C# compiler
// that ships with Windows (see app/build.ps1), so the code stays within C# 5.

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace DSHProxy
{
    internal static class Dbg
    {
        private static readonly bool On = Environment.GetEnvironmentVariable("DSHProxyDebug") == "1";
        private static readonly object Gate = new object();

        public static void Write(string what)
        {
            if (!On) return;
            try
            {
                lock (Gate)
                    File.AppendAllText(Path.Combine(Path.GetTempPath(), "dshproxy-paint.log"),
                        DateTime.Now.ToString("HH:mm:ss.fff") + " " + what + Environment.NewLine);
            }
            catch (Exception) { }
        }
    }

    internal static class Program
    {
        // A second launch signals this event, so the instance already in the tray
        // brings its window up instead of showing an "already running" box.
        private const string ShowEvent = "dshproxy-windows-app-show";

        [STAThread]
        private static void Main(string[] args)
        {
            // The interface is in English, so dates and numbers are formatted in
            // English too. Without this they follow the Windows regional setting
            // and come out mixed (English weekday names beside local ones), which
            // reads like a bug. Times are still converted to the machine's own
            // time zone.
            var display = CultureInfo.GetCultureInfo("en-US");
            CultureInfo.DefaultThreadCurrentCulture = display;
            CultureInfo.DefaultThreadCurrentUICulture = display;
            Application.CurrentCulture = display;

            bool created;
            // --preview: a second window that only reads the status of the
            // running gateway; it starts, stops and changes nothing, and has
            // no tray icon. Used to check the layout.
            var previewing = Array.IndexOf(args, "--preview-limits") >= 0 || Array.IndexOf(args, "--preview") >= 0;
            MainForm.ReadOnly = Array.IndexOf(args, "--preview") >= 0;
            using (var mutex = new Mutex(true, previewing ? "dshproxy-windows-app-preview-" + Guid.NewGuid().ToString("N") : "dshproxy-windows-app", out created))
            {
                if (!created)
                {
                    // A second launch (desktop shortcut, Start menu) should bring
                    // up the window that is already running in the tray rather
                    // than complain about it.
                    try
                    {
                        using (var show = EventWaitHandle.OpenExisting(ShowEvent))
                        {
                            show.Set();
                            return;
                        }
                    }
                    catch (Exception)
                    {
                        Msg.Show("DeepSeekProxy is already running. Open it from the tray icon.", "DeepSeekProxy", MessageBoxButtons.OK, MessageBoxIcon.Information);
                    }
                    return;
                }
                // Created before the window so a concurrent second launch can
                // always find it.
                var showEventHandle = new EventWaitHandle(false, EventResetMode.AutoReset, ShowEvent);
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                // --preview-limits <file.json>: shows the Accounts tab with
                // sample limits and starts nothing. Used to check the layout.
                var preview = Array.IndexOf(args, "--preview-limits");
                if (preview >= 0 && preview + 1 < args.Length)
                {
                    Application.Run(new MainForm(false, File.ReadAllText(args[preview + 1])));
                    return;
                }
                Application.Run(new MainForm(Array.IndexOf(args, "--hidden") >= 0, null, ShowEvent));
            }
        }
    }

    // The app icon embedded in the program (app/icon/DSHProxy.ico). Loading it
    // at the size wanted picks the matching frame, so the tray and title bar
    // icons are sharp instead of a scaled 32 px frame.
    internal static class AppIcon
    {
        public static Icon Load(Size size)
        {
            using (var stream = typeof(AppIcon).Assembly.GetManifestResourceStream("app.ico"))
            {
                if (stream == null) return null;
                try { return new Icon(stream, size); }
                catch (ArgumentException) { return null; }
            }
        }
    }

    // Controls.Clear only takes the children off a panel: their windows, and the
    // glass and bitmaps kept for them, would stay until the program ends. This
    // takes them off and releases them. The release happens a moment later, on
    // the same thread, because the caller may be inside a click on one of them.
    internal static class Children
    {
        public static void Release(Control parent)
        {
            if (parent.Controls.Count == 0) return;
            var old = new Control[parent.Controls.Count];
            parent.Controls.CopyTo(old, 0);
            parent.Controls.Clear();
            var context = SynchronizationContext.Current;
            if (context is WindowsFormsSynchronizationContext) context.Post(_ => Dispose(old), null);
            else Dispose(old);
        }

        private static void Dispose(Control[] controls)
        {
            foreach (var control in controls) control.Dispose();
        }
    }

    // Provider logos embedded in the program (see app/logos). Unknown names
    // get null, and callers leave the space empty.
    internal static class Logos
    {
        private static readonly Dictionary<string, Image> Cache = new Dictionary<string, Image>();

        public static Image Get(string provider)
        {
            if (string.IsNullOrEmpty(provider)) return null;
            Image image;
            if (Cache.TryGetValue(provider, out image)) return image;
            using (var stream = typeof(Logos).Assembly.GetManifestResourceStream("logo." + provider + ".png"))
            {
                image = stream == null ? null : new Bitmap(Image.FromStream(stream));
            }
            Cache[provider] = image;
            return image;
        }

        // A logo for a list row: `size` pixels, centred in a slot as tall as
        // the row, so a list with logos keeps the row height it had without.
        // Null when there is no logo of that name.
        public static Image Slot(string provider, int size, int rowHeight)
        {
            using (var logo = Sized(provider, size))
            {
                if (logo == null) return null;
                var slot = new Bitmap(size, rowHeight);
                using (var g = Graphics.FromImage(slot)) g.DrawImage(logo, 0, (rowHeight - size) / 2, size, size);
                return slot;
            }
        }

        // A copy drawn at `size` pixels, for list views and buttons.
        public static Image Sized(string provider, int size)
        {
            var source = Get(provider);
            if (source == null) return null;
            var bitmap = new Bitmap(size, size);
            using (var g = Graphics.FromImage(bitmap))
            {
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.DrawImage(source, 0, 0, size, size);
            }
            return bitmap;
        }
    }

    internal static class Json
    {
        public static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        public static string Str(object value)
        {
            return value == null ? "" : Convert.ToString(value, CultureInfo.InvariantCulture);
        }

        public static Dictionary<string, object> Obj(object value)
        {
            return value as Dictionary<string, object> ?? new Dictionary<string, object>();
        }

        // DeserializeObject returns lists as object[]; Deserialize<T> returns
        // ArrayList. Both are accepted.
        public static ArrayList Arr(object value)
        {
            var list = value as ArrayList;
            if (list != null) return list;
            var array = value as object[];
            return array != null ? new ArrayList(array) : new ArrayList();
        }

        public static object Get(Dictionary<string, object> map, string key)
        {
            object value;
            return map != null && map.TryGetValue(key, out value) ? value : null;
        }

        public static bool Bool(Dictionary<string, object> map, string key)
        {
            var value = Get(map, key);
            return value is bool && (bool)value;
        }

        public static double Num(Dictionary<string, object> map, string key, double fallback)
        {
            var value = Get(map, key);
            if (value == null) return fallback;
            try { return Convert.ToDouble(value, CultureInfo.InvariantCulture); }
            catch (FormatException) { return fallback; }
            catch (InvalidCastException) { return fallback; }
        }
    }

    internal static class Format
    {
        public static DateTime? ParseTime(string iso)
        {
            if (string.IsNullOrEmpty(iso)) return null;
            DateTime parsed;
            if (DateTime.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out parsed)) return parsed.ToLocalTime();
            return null;
        }

        public static string Until(DateTime when)
        {
            var span = when - DateTime.Now;
            if (span.TotalSeconds <= 0) return "now";
            if (span.TotalMinutes < 60) return string.Format("{0} min", Math.Max(1, (int)Math.Ceiling(span.TotalMinutes)));
            if (span.TotalHours < 24) return string.Format("{0} h {1} min", (int)span.TotalHours, span.Minutes);
            return string.Format("{0} d {1} h", (int)span.TotalDays, span.Hours);
        }

        public static string Reset(string iso)
        {
            var when = ParseTime(iso);
            if (!when.HasValue) return "reset time not reported";
            var day = when.Value.Date == DateTime.Today ? "today" : when.Value.Date == DateTime.Today.AddDays(1) ? "tomorrow" : when.Value.ToString("ddd d MMM", CultureInfo.CurrentCulture);
            return string.Format("resets in {0} ({1} {2})", Until(when.Value), day, when.Value.ToString("HH:mm", CultureInfo.CurrentCulture));
        }

        public static string Ago(DateTime when)
        {
            var span = DateTime.Now - when;
            if (span.TotalSeconds < 45) return "just now";
            if (span.TotalMinutes < 60) return string.Format("{0} min ago", (int)Math.Round(span.TotalMinutes));
            return when.ToString("HH:mm", CultureInfo.CurrentCulture);
        }
    }

    internal sealed class ControlException : Exception
    {
        public ControlException(string message) : base(message) { }
    }

    // Calls the running gateway's local control API. The token is read from
    // the data folder on every call, because the gateway makes a new one each
    // time it starts.
    internal sealed class GatewayControl
    {
        private readonly Func<string> origin;

        public GatewayControl(Func<string> origin)
        {
            this.origin = origin;
        }

        public static string Home()
        {
            var home = Environment.GetEnvironmentVariable("DSHPROXY_HOME");
            return string.IsNullOrEmpty(home) ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".dshproxy") : home;
        }

        // Initial gateway origin from settings.json, so startup probes use a
        // configured custom port before the first `status --json` completes.
        public static string ConfiguredOrigin()
        {
            const string fallback = "http://127.0.0.1:8417";
            try
            {
                var file = Path.Combine(Home(), "settings.json");
                if (!File.Exists(file)) return fallback;
                var text = File.ReadAllText(file, Encoding.UTF8).TrimStart('\uFEFF');
                var parsed = Json.Serializer.DeserializeObject(text) as Dictionary<string, object>;
                if (parsed == null) return fallback;
                var host = Json.Str(Json.Get(parsed, "host")).Trim();
                if (host != "127.0.0.1" && host != "::1" && host != "localhost") host = "127.0.0.1";
                var port = (int)Math.Round(Json.Num(parsed, "port", 8417));
                if (port < 1024 || port > 65535) port = 8417;
                return "http://" + (host.IndexOf(':') >= 0 ? "[" + host + "]" : host) + ":" + port.ToString(CultureInfo.InvariantCulture);
            }
            catch (Exception) { return fallback; }
        }

        private static string Token()
        {
            var file = Path.Combine(Home(), "control.token");
            if (!File.Exists(file)) throw new ControlException("The gateway is not running. Press Start first.");
            return File.ReadAllText(file).Trim();
        }

        public string CallRaw(string method, string path, object body, int timeoutMs)
        {
            var request = (HttpWebRequest)WebRequest.Create(origin() + "/dshproxy/control/" + path);
            request.Method = method;
            request.Timeout = timeoutMs;
            request.ReadWriteTimeout = timeoutMs;
            request.Headers["x-dshproxy-token"] = Token();
            request.Accept = "application/json";
            if (body != null)
            {
                var bytes = Encoding.UTF8.GetBytes(Json.Serializer.Serialize(body));
                request.ContentType = "application/json";
                request.ContentLength = bytes.Length;
                using (var stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
            }
            try
            {
                using (var response = (HttpWebResponse)request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    return reader.ReadToEnd();
                }
            }
            catch (WebException error)
            {
                var response = error.Response as HttpWebResponse;
                if (response == null) throw new ControlException("The gateway did not answer. Is it running?");
                using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    var text = reader.ReadToEnd();
                    try { throw new ControlException(Json.Str(Json.Get(Json.Obj(Json.Serializer.DeserializeObject(text)), "error"))); }
                    catch (ArgumentException) { throw new ControlException(text.Length > 0 ? text : error.Message); }
                }
            }
        }

        public Dictionary<string, object> Call(string method, string path, object body, int timeoutMs)
        {
            return Json.Obj(Json.Serializer.DeserializeObject(CallRaw(method, path, body, timeoutMs)));
        }
    }

    // A horizontal bar showing how much of a limit is left.
    internal sealed class Meter : System.Windows.Forms.Control
    {
        private double left;
        private Color fillColor = Theme.Ok;

        public Meter()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            Height = 8;
            Margin = new Padding(8, 9, 16, 9);
        }

        public double LeftPercent
        {
            get { return left; }
            set { left = Math.Max(0, Math.Min(100, value)); Invalidate(); }
        }

        // The colour of the bar, set by the page from the limit's level.
        public Color Fill
        {
            get { return fillColor; }
            set { fillColor = value; Invalidate(); }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            Glass.PaintBehind(e.Graphics, this, ClientRectangle);
            var bounds = new RectangleF(0, 0, Width - 1, Height - 1);
            using (var track = new SolidBrush(Theme.Track)) FillRounded(e.Graphics, track, bounds);
            var width = (float)((Width - 1) * left / 100.0);
            if (width >= 2)
            {
                var color = fillColor;
                using (var fill = new LinearGradientBrush(new RectangleF(0, 0, Math.Max(width, 2), Height), ControlPaint.Dark(color, 0.25f), color, LinearGradientMode.Horizontal)) FillRounded(e.Graphics, fill, new RectangleF(0, 0, width, Height - 1));
            }
        }

        private static void FillRounded(Graphics g, Brush brush, RectangleF r)
        {
            var radius = Math.Min(r.Height, r.Width);
            using (var path = new GraphicsPath())
            {
                path.AddArc(r.X, r.Y, radius, r.Height, 90, 180);
                path.AddArc(r.Right - radius, r.Y, radius, r.Height, 270, 180);
                path.CloseFigure();
                g.FillPath(brush, path);
            }
        }
    }

    internal sealed class Choice
    {
        public readonly string Key;
        public readonly string Label;

        public Choice(string key, string label)
        {
            Key = key;
            Label = label;
        }

        public override string ToString()
        {
            return Label;
        }
    }

    // Ends a process this program started, and anything that process started.
    internal static class ProcessTree
    {
        public static void Kill(Process process)
        {
            try
            {
                if (process.HasExited) return;
                // A taskkill that cannot be started (blocked or missing) still
                // leaves the process itself to be ended below.
                try
                {
                    var taskkill = Path.Combine(Environment.SystemDirectory, "taskkill.exe");
                    using (var kill = Process.Start(new ProcessStartInfo(taskkill, "/PID " + process.Id.ToString(CultureInfo.InvariantCulture) + " /T /F") { CreateNoWindow = true, UseShellExecute = false })) kill.WaitForExit(10000);
                }
                catch (System.ComponentModel.Win32Exception) { }
                if (!process.HasExited) process.Kill();
                process.WaitForExit(5000);
            }
            catch (System.ComponentModel.Win32Exception) { }
            // A process that was disposed meanwhile. It is an InvalidOperationException
            // as well; named so that nobody has to look that up.
            catch (ObjectDisposedException) { }
            catch (InvalidOperationException) { }
        }
    }

    // "Start with Windows": a value under the current user's Run key.
    internal static class Autostart
    {
        private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string Name = "DSHProxy";

        public static bool IsOn()
        {
            using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(RunKey)) return key != null && key.GetValue(Name) != null;
        }

        public static void Set(bool on)
        {
            using (var key = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(RunKey))
            {
                if (on) key.SetValue(Name, "\"" + Application.ExecutablePath + "\" --hidden");
                else key.DeleteValue(Name, false);
            }
        }
    }
}
