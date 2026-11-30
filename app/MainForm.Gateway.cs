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
    internal sealed partial class MainForm
    {
        // ---------- gateway process ----------

        private void AppendLog(string line)
        {
            if (line == null) return;
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(AppendLog), line);
                return;
            }
            if (logBox.TextLength > 400000) logBox.Text = logBox.Text.Substring(200000);
            logBox.AppendText(line + Environment.NewLine);
        }

        private bool GatewayAnswers()
        {
            return GatewayAnswers(lastOrigin);
        }

        // Takes up to a second and a half. It touches nothing of the window,
        // so a thread other than the window's can ask it.
        private static bool GatewayAnswers(string origin)
        {
            try
            {
                var request = (HttpWebRequest)WebRequest.Create(origin + "/dshproxy/status");
                request.Timeout = 1500;
                using (var response = (HttpWebResponse)request.GetResponse()) return (int)response.StatusCode == 200;
            }
            catch (WebException error)
            {
                // An answer other than 200 comes with its response, which
                // keeps the connection until it is closed.
                if (error.Response != null) error.Response.Close();
                return false;
            }
        }

        // True when a gateway process was started here.
        private bool StartGateway()
        {
            return StartGatewayKnowing(null);
        }

        // `answers`: whether a gateway answers at the address already, when
        // the caller has asked that on another thread; null to ask it here.
        private bool StartGatewayKnowing(bool? answers)
        {
            if (ReadOnly) return false;
            if (gateway != null && !gateway.HasExited) return false;
            // A start from here ends the watch for a gateway that stops late.
            lateStopWatch = null;
            // A count from before this start says nothing about what is in flight now.
            ForgetInFlight();
            if (answers ?? GatewayAnswers())
            {
                AppendLog("A gateway is already running on " + lastOrigin + "; showing its status.");
                return false;
            }
            try
            {
                var started = cli.StartHidden(new[] { "start" });
                // The process of an earlier start has ended (see above): its
                // handle is released with it.
                if (gateway != null) gateway.Dispose();
                gateway = started;
                gatewayStartedAt = DateTime.UtcNow;
                started.EnableRaisingEvents = true;
                started.OutputDataReceived += (s, e) => AppendLog(e.Data);
                started.ErrorDataReceived += (s, e) => AppendLog(e.Data);
                started.Exited += (s, e) =>
                {
                    AppendLog("Gateway stopped.");
                    GatewayExited(started);
                };
                started.BeginOutputReadLine();
                started.BeginErrorReadLine();
                AppendLog("Starting the gateway...");
                // A live process that has not answered yet: Starting, Stop on, Start off.
                ShowGateway(false);
                CheckQuickly();
                return true;
            }
            catch (System.ComponentModel.Win32Exception error)
            {
                AppendLog("Could not start the gateway: " + error.Message);
                return false;
            }
        }

        // The process of a gateway started here has ended: nothing is in flight in it.
        private void GatewayExited(Process ended)
        {
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action<Process>(GatewayExited), ended); }
                catch (InvalidOperationException) { }
                return;
            }
            // Stopped or replaced before it ended: this window holds it no
            // longer, and its handle is released.
            if (gateway != ended) ended.Dispose();
            if (gateway != ended || quitting) return;
            ForgetInFlight();
            // It was starting or not answering: now there is no process. A
            // gateway that was answering is seen to be gone by the checks.
            if (shownAs != GatewayShown.Running) ShowGateway(false);
        }

        // The gateway this window started is still a live process.
        private bool OwnGatewayAlive
        {
            get
            {
                var mine = gateway;
                try { return mine != null && !mine.HasExited; }
                catch (InvalidOperationException) { return false; }
                catch (System.ComponentModel.Win32Exception) { return false; }
            }
        }

        // The header says Not answering: the gateway this window started is a
        // live process that does not answer. It may be busy, not gone. One
        // missed check is not that: the header still says Running then, and
        // Stop, Quit and a restart ask what they ask of a gateway that answers.
        private bool Unanswered
        {
            get { return shownAs == GatewayShown.NotAnswering && OwnGatewayAlive; }
        }

        private void StopGateway()
        {
            if (ReadOnly) return;
            // Stopped from here: a gateway that then ends is not started again.
            lateStopWatch = null;
            if (gateway == null || gateway.HasExited)
            {
                if (GatewayAnswers()) AppendLog("The running gateway was not started by this window. Stop it from the window it was started in.");
                return;
            }
            // Stops the gateway and the backend it started.
            try
            {
                var taskkill = Path.Combine(Environment.SystemDirectory, "taskkill.exe");
                using (var kill = Process.Start(new ProcessStartInfo(taskkill, "/PID " + gateway.Id + " /T /F") { CreateNoWindow = true, UseShellExecute = false })) kill.WaitForExit(10000);
            }
            catch (System.ComponentModel.Win32Exception error)
            {
                AppendLog("Could not stop the gateway: " + error.Message);
            }
            gateway = null;
            ForgetInFlight();
            // Stopped while it was starting or not answering: the header says Stopped now.
            if (shownAs != GatewayShown.Running && !quitting) ShowGateway(false);
            CheckQuickly();
            try { File.Delete(Path.Combine(GatewayControl.Home(), "control.token")); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }

        // The count of requests in flight is no longer known: it is 0 until the
        // gateway reports one again.
        private void ForgetInFlight()
        {
            inFlight = 0;
            fastInFlight = 0;
            gatewayAnswered = false;
            // The next answer is read afresh, even if it is the same text.
            fastBody = null;
        }
    }
}
