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
    // `dshproxy stop --when-idle --wait 300`: asks the running gateway to stop
    // at a moment with no request in flight. It answers {"stopped":true} with
    // exit code 0 once the gateway has stopped, or {"stopped":false,"inFlight":N}
    // with exit code 2 when the wait ran out and the gateway keeps running.
    // Anything else (no gateway, an older gateway that cannot do this, an
    // answer that did not arrive) is exit code 1 with one sentence. Run
    // blocks, so it is called off the UI thread; Cancel may be called from any
    // thread and ends the command, which the gateway takes as "keep running".
    internal sealed class IdleStop
    {
        public enum Outcome { Stopped, StillBusy, NotDone, Cancelled }

        public sealed class Result
        {
            public Outcome Outcome;
            // The requests still in flight when the wait ran out.
            public int InFlight;
            // Why it was not done, in the command line's own words.
            public string Message;
        }

        public const int WaitSeconds = 300;

        public static string[] Command()
        {
            return new[] { "stop", "--when-idle", "--wait", WaitSeconds.ToString(CultureInfo.InvariantCulture) };
        }

        // What a finished command said.
        public static Result Read(int exitCode, string output, string errors)
        {
            Dictionary<string, object> answer = null;
            try { answer = Json.Serializer.DeserializeObject((output ?? "").Trim()) as Dictionary<string, object>; }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            var stopped = answer == null ? null : Json.Get(answer, "stopped");
            if (exitCode == 0 && stopped is bool && (bool)stopped) return new Result { Outcome = Outcome.Stopped };
            if (exitCode == 2 && stopped is bool && !(bool)stopped && Json.Get(answer, "inFlight") is int && (int)Json.Get(answer, "inFlight") >= 0)
                return new Result { Outcome = Outcome.StillBusy, InFlight = (int)Json.Get(answer, "inFlight") };
            var message = VideoSettings.Failure(new Cli.Result { Code = exitCode, Out = "", Err = errors ?? "" });
            return new Result { Outcome = Outcome.NotDone, Message = exitCode == 0 || exitCode == 2 ? "DSHProxy did not answer as expected when asked to stop the gateway at an idle moment." : message };
        }

        private readonly Func<Process> start;
        private readonly object gate = new object();
        private Process process;
        private bool cancelled;

        public IdleStop(Func<Process> start)
        {
            this.start = start;
        }

        private bool Cancelled
        {
            get { lock (gate) return cancelled; }
        }

        // The command is ended while the lock is held, and Run lets go of it
        // under the same lock before disposing it: Cancel never holds a
        // process that is being disposed.
        public void Cancel()
        {
            lock (gate)
            {
                cancelled = true;
                if (process != null) ProcessTree.Kill(process);
            }
        }

        public Result Run()
        {
            if (Cancelled) return new Result { Outcome = Outcome.Cancelled };
            Process command;
            try { command = start(); }
            catch (System.ComponentModel.Win32Exception) { return new Result { Outcome = Outcome.NotDone, Message = "The DSHProxy command could not be started." }; }
            catch (InvalidOperationException) { return new Result { Outcome = Outcome.NotDone, Message = "The DSHProxy command could not be started." }; }
            try
            {
                bool stopNow;
                lock (gate)
                {
                    process = command;
                    stopNow = cancelled;
                }
                if (stopNow)
                {
                    lock (gate) ProcessTree.Kill(command);
                    return new Result { Outcome = Outcome.Cancelled };
                }
                try { command.StandardInput.Close(); }
                catch (InvalidOperationException) { }
                catch (IOException) { }
                var output = command.StandardOutput.ReadToEndAsync();
                var errors = command.StandardError.ReadToEndAsync();
                // The command itself gives up a minute after the wait.
                if (!command.WaitForExit((WaitSeconds + 90) * 1000))
                {
                    lock (gate) ProcessTree.Kill(command);
                    return Cancelled ? new Result { Outcome = Outcome.Cancelled } : new Result { Outcome = Outcome.NotDone, Message = "The DSHProxy command did not finish in time." };
                }
                // A gateway that stopped in the moment Cancel was pressed has stopped.
                var read = Read(command.ExitCode, Text(output), Text(errors));
                if (read.Outcome != Outcome.Stopped && Cancelled) return new Result { Outcome = Outcome.Cancelled };
                return read;
            }
            catch (InvalidOperationException) { return Cancelled ? new Result { Outcome = Outcome.Cancelled } : new Result { Outcome = Outcome.NotDone, Message = "The DSHProxy command ended unexpectedly." }; }
            finally
            {
                lock (gate) process = null;
                command.Dispose();
            }
        }

        private static string Text(System.Threading.Tasks.Task<string> reading)
        {
            try { return reading.Wait(5000) ? reading.Result : ""; }
            catch (AggregateException) { return ""; }
        }
    }
}
