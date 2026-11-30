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
    // What this program knows of the Krea sign-in, all of it from the
    // separate helper (bin\dshproxy-krea.js): whether a sign-in is present and
    // until when, the consent address of a sign-in in progress, and how that
    // ended. The sign-in itself never reaches this program.
    internal static class Krea
    {
        public sealed class State
        {
            public bool SignedIn;
            // Local time. Only meaningful when signed in.
            public DateTime Until;
        }

        public static string[] StatusCommand() { return new[] { "status" }; }
        public static string[] LoginCommand() { return new[] { "login" }; }
        public static string[] LogoutCommand() { return new[] { "logout" }; }

        private static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        // Reads the one line `status` prints: {"signedIn":true,"expiresAt":<ms
        // since 1970>} or {"signedIn":false}. Null for anything else,
        // including a sign-in said to last until a time already past.
        public static State ParseStatus(string output, DateTime nowUtc)
        {
            var text = (output ?? "").Trim();
            if (text.Length == 0 || text.Length > 512 || text.IndexOf('\n') >= 0) return null;
            object parsed;
            try { parsed = Json.Serializer.DeserializeObject(text); }
            catch (ArgumentException) { return null; }
            catch (InvalidOperationException) { return null; }
            var root = parsed as Dictionary<string, object>;
            if (root == null) return null;
            var signedIn = Json.Get(root, "signedIn");
            if (!(signedIn is bool)) return null;
            if (!(bool)signedIn) return new State();
            var expires = Json.Get(root, "expiresAt");
            if (!(expires is int) && !(expires is long) && !(expires is double) && !(expires is decimal)) return null;
            var ms = Convert.ToDouble(expires, CultureInfo.InvariantCulture);
            // Not before now, not after the year 2100.
            if (double.IsNaN(ms) || ms > 4102444800000d) return null;
            var until = Epoch.AddMilliseconds(Math.Floor(ms));
            if (until <= nowUtc) return null;
            return new State { SignedIn = true, Until = until.ToLocalTime() };
        }

        public static string Describe(State state)
        {
            return state.SignedIn ? "Signed in \u00B7 until " + state.Until.ToString("ddd d MMM yyyy, HH:mm", CultureInfo.CurrentCulture) : "Not signed in";
        }

        private static readonly string[] Hosts = { "krea.ai", "www.krea.ai", "api.krea.ai" };

        // The consent address to open, from the first line `login` prints, or
        // null when that line is not one: it has to be an https address on
        // krea.ai, www.krea.ai or api.krea.ai, written plainly. Checked twice,
        // as text and as a parsed address, so that no way of writing another
        // host (a name in front of an @, a port, an escaped or foreign letter)
        // gets through.
        public static string ConsentAddress(string line)
        {
            var text = (line ?? "").Trim();
            const string scheme = "https://";
            if (text.Length <= scheme.Length || text.Length > 4096 || !text.StartsWith(scheme, StringComparison.Ordinal)) return null;
            foreach (var c in text) if (c <= 0x20 || c >= 0x7F || c == '\\') return null;
            var end = text.IndexOfAny(new[] { '/', '?', '#' }, scheme.Length);
            var authority = end < 0 ? text.Substring(scheme.Length) : text.Substring(scheme.Length, end - scheme.Length);
            if (Array.IndexOf(Hosts, authority) < 0) return null;
            Uri uri;
            if (!Uri.TryCreate(text, UriKind.Absolute, out uri)) return null;
            if (uri.Scheme != Uri.UriSchemeHttps || !uri.IsDefaultPort || uri.UserInfo.Length > 0 || Array.IndexOf(Hosts, uri.Host) < 0) return null;
            return text;
        }

        // Opens a consent address in the default browser. Nothing but an
        // address ConsentAddress accepts is ever handed to the shell.
        public static bool Open(string address)
        {
            if (address == null || ConsentAddress(address) != address) return false;
            try
            {
                using (Process.Start(new ProcessStartInfo(address) { UseShellExecute = true })) { }
                return true;
            }
            catch (System.ComponentModel.Win32Exception) { return false; }
            catch (InvalidOperationException) { return false; }
        }

        public enum Outcome
        {
            SignedIn,
            Cancelled,
            // The helper's own codes.
            Refused,
            LoginRequired,
            Uncertain,
            // Stopped by this program.
            AddressRefused,
            BrowserNotOpened,
            NoAddressInTime,
            NotFinishedInTime,
            // The helper could not be started, or ended in a way it does not name.
            NotStarted,
            EndedWithoutAddress,
            Failed
        }

        // How a finished `login` ended: exit 0 is signed in, otherwise the
        // code it printed. Its error text is read for that code only and never shown.
        public static Outcome Ended(int exitCode, string errors)
        {
            if (exitCode == 0) return Outcome.SignedIn;
            var outcome = Outcome.Failed;
            foreach (var line in (errors ?? "").Split('\n'))
            {
                switch (line.Trim())
                {
                    case "KREA_REFUSED": outcome = Outcome.Refused; break;
                    case "KREA_LOGIN_REQUIRED": outcome = Outcome.LoginRequired; break;
                    case "KREA_UNCERTAIN": outcome = Outcome.Uncertain; break;
                }
            }
            return outcome;
        }

        // One fixed sentence for each way a sign-in can end.
        public static string Message(Outcome outcome)
        {
            switch (outcome)
            {
                case Outcome.SignedIn: return "Signed in to Krea.";
                case Outcome.Cancelled: return "Sign-in cancelled: the Krea helper was stopped.";
                case Outcome.Refused: return "Krea sign-in did not complete (KREA_REFUSED): it was refused or closed in the browser, took longer than three minutes, or Krea could not be reached.";
                case Outcome.LoginRequired: return "Krea sign-in did not complete (KREA_LOGIN_REQUIRED): no sign-in is present.";
                case Outcome.Uncertain: return "Krea sign-in ended uncertain (KREA_UNCERTAIN): the helper could not tell whether it completed.";
                case Outcome.AddressRefused: return "Refused: the Krea helper gave a consent address that is not an https address on krea.ai, www.krea.ai or api.krea.ai. It was not opened, and the helper was stopped.";
                case Outcome.BrowserNotOpened: return "The consent page could not be opened in your browser. The Krea helper was stopped.";
                case Outcome.NoAddressInTime: return "The Krea helper gave no consent address within a minute. It was stopped.";
                case Outcome.NotFinishedInTime: return "The Krea helper did not finish in time. It was stopped.";
                case Outcome.NotStarted: return "The Krea helper could not be started.";
                case Outcome.EndedWithoutAddress: return "The Krea helper ended without giving a consent address.";
                default: return "The Krea helper ended with an error it did not name.";
            }
        }
    }

    // One sign-in: the helper's `login` from its start to its end. Run blocks,
    // so it is called off the UI thread, and says how the sign-in ended.
    // Cancel may be called from any thread and stops the helper. The consent
    // address goes from the helper's first line to `open` and nowhere else.
    internal sealed class KreaLogin
    {
        private readonly Func<Process> start;
        private readonly Func<string, bool> open;
        private readonly object gate = new object();
        private Process process;
        private bool cancelled;

        // The helper first asks Krea where to sign in (up to 45 seconds), then
        // waits up to three minutes for the browser and saves the sign-in.
        public int AddressMs = 60000;
        public int FinishMs = 240000;

        public KreaLogin(Func<Process> start, Func<string, bool> open)
        {
            this.start = start;
            this.open = open;
        }

        private bool Cancelled
        {
            get { lock (gate) return cancelled; }
        }

        // The helper is ended while the lock is held, and Run lets go of it
        // under the same lock before disposing it: Cancel never holds a
        // process that is being disposed.
        public void Cancel()
        {
            lock (gate)
            {
                cancelled = true;
                if (process != null) Stop(process);
            }
        }

        // Ends the helper and anything it started. Under the lock, like Cancel.
        private void Stop(Process helper)
        {
            lock (gate) ProcessTree.Kill(helper);
        }

        public Krea.Outcome Run(Action waiting)
        {
            if (Cancelled) return Krea.Outcome.Cancelled;
            Process helper;
            try { helper = start(); }
            catch (System.ComponentModel.Win32Exception) { return Krea.Outcome.NotStarted; }
            catch (InvalidOperationException) { return Krea.Outcome.NotStarted; }
            if (helper == null) return Krea.Outcome.NotStarted;
            try
            {
                bool stopNow;
                lock (gate)
                {
                    process = helper;
                    stopNow = cancelled;
                }
                if (stopNow)
                {
                    Stop(helper);
                    return Krea.Outcome.Cancelled;
                }
                // Nothing is typed to the helper.
                try { helper.StandardInput.Close(); }
                catch (InvalidOperationException) { }
                catch (IOException) { }
                var errors = helper.StandardError.ReadToEndAsync();
                var first = helper.StandardOutput.ReadLineAsync();
                string line = null;
                var answered = false;
                try
                {
                    answered = first.Wait(AddressMs);
                    if (answered) line = first.Result;
                }
                catch (AggregateException) { answered = true; }
                if (Cancelled)
                {
                    Stop(helper);
                    return Krea.Outcome.Cancelled;
                }
                if (!answered)
                {
                    Stop(helper);
                    return Krea.Outcome.NoAddressInTime;
                }
                if (line == null)
                {
                    // The helper ended before it had an address to give.
                    if (!helper.WaitForExit(15000))
                    {
                        Stop(helper);
                        return Krea.Outcome.NotFinishedInTime;
                    }
                    if (Cancelled) return Krea.Outcome.Cancelled;
                    var early = Krea.Ended(helper.ExitCode, Text(errors));
                    return early == Krea.Outcome.SignedIn ? Krea.Outcome.EndedWithoutAddress : early;
                }
                var address = Krea.ConsentAddress(line);
                if (address == null)
                {
                    Stop(helper);
                    return Krea.Outcome.AddressRefused;
                }
                bool opened;
                try { opened = open(address); }
                catch (Exception) { opened = false; }
                if (!opened)
                {
                    Stop(helper);
                    return Krea.Outcome.BrowserNotOpened;
                }
                if (waiting != null) waiting();
                // Whatever else the helper prints is read so it cannot block
                // on a full pipe, and is not kept.
                helper.StandardOutput.ReadToEndAsync();
                if (!helper.WaitForExit(FinishMs))
                {
                    Stop(helper);
                    return Cancelled ? Krea.Outcome.Cancelled : Krea.Outcome.NotFinishedInTime;
                }
                if (Cancelled) return Krea.Outcome.Cancelled;
                return Krea.Ended(helper.ExitCode, Text(errors));
            }
            catch (InvalidOperationException) { return Cancelled ? Krea.Outcome.Cancelled : Krea.Outcome.Failed; }
            finally
            {
                lock (gate) process = null;
                helper.Dispose();
            }
        }

        private static string Text(System.Threading.Tasks.Task<string> reading)
        {
            try { return reading.Wait(5000) ? reading.Result : ""; }
            catch (AggregateException) { return ""; }
        }
    }
}
