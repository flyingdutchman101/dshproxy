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
    // What the command line says about DeepSeek Harness and the video tools,
    // the plugin in integrations\dsh-video. This program looks at no profile
    // and installs nothing itself; it runs two commands and reads the one
    // JSON line each prints:
    //
    //   dshproxy dsh bundle status --json     looks, changes nothing
    //   dshproxy dsh bundle install --json    has DeepSeek Harness's own command install the plugin
    //
    //   {"harness":"found"|"not-found","harnessRunning":true,"profile":"desktop","profileExists":true,
    //    "bundle":"installed"|"switched-off"|"other-folder"|"folder-missing"|"not-installed",
    //    "folder":"...","linkedTo":"..."|null,"version":"0.1.0"|null,"canInstall":true,"canInstallAfterQuit":false,"reason":"..."}
    //   {"ok":true,"bundle":"installed","message":"...","log":"..."|null}
    //
    // A line that is not that shape, and a command that fails, are a state
    // of their own, "could not be read": nothing here throws on a bad line.
    // The sentences the app shows about the video tools are all here, so the
    // checklist, the result and the page say the same thing in the same words.
    internal sealed class HarnessSetup
    {
        public enum Kind { Installed, SwitchedOff, OtherFolder, FolderMissing, NotInstalled, NeverOpened, NotFound, Unreadable }

        // What an Apply does about the video tools.
        public enum Plan { Nothing, Install, InstallAfterQuit, Cannot, Unknown }

        // What an Apply did about them.
        public enum Outcome { NothingToInstall, Installed, Failed, Skipped }

        public Kind State;
        public bool HarnessFound;
        public bool ProfileExists;
        public bool HarnessRunning;
        public bool CanInstall;
        // Nothing but a running DeepSeek Harness is in the way.
        public bool CanInstallAfterQuit;
        // This DSHProxy's folder of the video tools; "" when not said.
        public string Folder = "";
        // The folder the profile points at; "" when none.
        public string LinkedTo = "";
        public string Version = "";
        // One sentence from the command line: why the tools cannot be
        // installed, or why nothing could be read.
        public string Reason = "";

        public static string[] StatusCommand()
        {
            return new[] { "dsh", "bundle", "status", "--json" };
        }

        public static string[] InstallCommand()
        {
            return new[] { "dsh", "bundle", "install", "--json" };
        }

        // Whether a DeepSeek Harness process is left. A process list that
        // cannot be read counts as one. Only ever looked at: this program
        // closes and ends no process of DeepSeek Harness.
        public static bool ProcessLeft()
        {
            try
            {
                var found = Process.GetProcessesByName("DeepSeek Harness");
                foreach (var process in found) process.Dispose();
                return found.Length > 0;
            }
            catch (InvalidOperationException) { return true; }
            catch (System.ComponentModel.Win32Exception) { return true; }
            catch (NotSupportedException) { return true; }
        }

        // The layout check puts its own answer here, so no process list is read.
        public static Func<bool> Running = ProcessLeft;

        // What the command line says is shown as text: no control characters, and not without end.
        private static string Clean(object value, int max)
        {
            var text = value as string;
            if (text == null) return "";
            var clean = new StringBuilder(text.Length);
            foreach (var c in text) clean.Append(c < 0x20 || c == 0x7F ? ' ' : c);
            var result = clean.ToString().Trim();
            return result.Length > max ? result.Substring(0, max - 1) + "\u2026" : result;
        }

        // The JSON object on the last line that has anything on it, or null.
        private static Dictionary<string, object> LastLine(string output)
        {
            var lines = (output ?? "").Replace("\r", "").Split('\n');
            for (var i = lines.Length - 1; i >= 0; i--)
            {
                var line = lines[i].Trim();
                if (line.Length == 0) continue;
                if (line.Length > 16384) return null;
                try { return Json.Serializer.DeserializeObject(line) as Dictionary<string, object>; }
                catch (ArgumentException) { return null; }
                catch (InvalidOperationException) { return null; }
            }
            return null;
        }

        public static HarnessSetup Unread(string why)
        {
            return new HarnessSetup { State = Kind.Unreadable, Reason = Clean(why, 300) };
        }

        // Reads the line `dsh bundle status --json` prints. Never throws.
        public static HarnessSetup Parse(string output)
        {
            if ((output ?? "").Trim().Length == 0) return Unread("DSHProxy gave no answer.");
            var root = LastLine(output);
            const string odd = "DSHProxy did not answer as expected.";
            if (root == null) return Unread(odd);
            var harness = Json.Get(root, "harness") as string;
            if (harness != "found" && harness != "not-found") return Unread(odd);
            if (!(Json.Get(root, "harnessRunning") is bool) || !(Json.Get(root, "profileExists") is bool) || !(Json.Get(root, "canInstall") is bool) || !(Json.Get(root, "canInstallAfterQuit") is bool)) return Unread(odd);
            var read = new HarnessSetup
            {
                HarnessFound = harness == "found",
                ProfileExists = Json.Bool(root, "profileExists"),
                HarnessRunning = Json.Bool(root, "harnessRunning"),
                CanInstall = Json.Bool(root, "canInstall"),
                CanInstallAfterQuit = Json.Bool(root, "canInstallAfterQuit"),
                Folder = Clean(Json.Get(root, "folder"), 400),
                LinkedTo = Clean(Json.Get(root, "linkedTo"), 400),
                Version = Clean(Json.Get(root, "version"), 24),
                Reason = Clean(Json.Get(root, "reason"), 300)
            };
            Kind bundle;
            switch (Json.Get(root, "bundle") as string)
            {
                case "installed": bundle = Kind.Installed; break;
                case "switched-off": bundle = Kind.SwitchedOff; break;
                case "other-folder": bundle = Kind.OtherFolder; break;
                case "folder-missing": bundle = Kind.FolderMissing; break;
                case "not-installed": bundle = Kind.NotInstalled; break;
                default: return Unread(odd);
            }
            // A profile that has the tools says so, wherever the program is.
            if (read.ProfileExists && (bundle == Kind.Installed || bundle == Kind.SwitchedOff)) read.State = bundle;
            else if (!read.HarnessFound) read.State = Kind.NotFound;
            else if (!read.ProfileExists) read.State = Kind.NeverOpened;
            else read.State = bundle;
            return read;
        }

        // What a finished `dsh bundle status --json` said.
        public static HarnessSetup Read(Cli.Result result)
        {
            if (result == null) return Unread("DSHProxy gave no answer.");
            return result.Code != 0 ? Unread(VideoSettings.Failure(result)) : Parse(result.Out);
        }

        public sealed class Install
        {
            public bool Ok;
            // The command line's sentence: for a failure, the last line of DeepSeek Harness's command.
            public string Message = "";
            public string Log = "";
        }

        // What a finished `dsh bundle install --json` said. Installed only
        // when the command says so and ended with code 0. Never throws.
        public static Install ReadInstall(Cli.Result result)
        {
            if (result == null) return new Install { Message = "DSHProxy gave no answer." };
            var root = LastLine(result.Out);
            var ok = root == null ? null : Json.Get(root, "ok");
            if (!(ok is bool))
                return new Install { Message = result.Code != 0 ? VideoSettings.Failure(result) : "DSHProxy did not answer as expected, so it is not known whether the video tools were installed." };
            return new Install { Ok = (bool)ok && result.Code == 0, Message = Clean(Json.Get(root, "message"), 400), Log = Clean(Json.Get(root, "log"), 400) };
        }

        public Plan Planned
        {
            get
            {
                switch (State)
                {
                    case Kind.Installed:
                    case Kind.SwitchedOff: return Plan.Nothing;
                    case Kind.Unreadable: return Plan.Unknown;
                    case Kind.NeverOpened:
                    case Kind.NotFound: return Plan.Cannot;
                    default:
                        if (CanInstall) return Plan.Install;
                        // Open is the one obstacle the person can take away
                        // on the spot; the command line says when it is the only one.
                        return CanInstallAfterQuit ? Plan.InstallAfterQuit : Plan.Cannot;
                }
            }
        }

        public bool WillInstall
        {
            get { return Planned == Plan.Install || Planned == Plan.InstallAfterQuit; }
        }

        // ----- the row and the line on the Video > DeepSeek Harness page -----

        public string RowText()
        {
            switch (State)
            {
                case Kind.Installed: return "Yes \u00B7 switched on" + (Version.Length > 0 ? " \u00B7 version " + Version : "");
                case Kind.SwitchedOff: return "Yes \u00B7 switched off in DeepSeek Harness";
                case Kind.OtherFolder: return "Yes \u00B7 from another folder";
                case Kind.FolderMissing: return "Not working \u00B7 its folder is gone";
                case Kind.NotInstalled: return "No \u00B7 Apply to DeepSeek Harness installs them";
                case Kind.NeverOpened: return "No \u00B7 DeepSeek Harness has not been opened yet";
                case Kind.NotFound: return "No \u00B7 DeepSeek Harness was not found";
                default: return "Could not be read";
            }
        }

        public Color RowColor()
        {
            switch (State)
            {
                case Kind.Installed: return Theme.Ok;
                case Kind.FolderMissing:
                case Kind.Unreadable: return Theme.Bad;
                default: return Theme.Warn;
            }
        }

        private const string ApplyName = "Apply to DeepSeek Harness";

        public string PageLine()
        {
            switch (State)
            {
                case Kind.Installed: return "The video tools are installed and switched on in DeepSeek Harness.";
                case Kind.SwitchedOff: return "The video tools are installed, but switched off in DeepSeek Harness. " + ApplyName + " leaves them off: you can switch them on in DeepSeek Harness under Plugins.";
                case Kind.OtherFolder: return "DeepSeek Harness has the video tools from another folder. " + Repair() + (LinkedTo.Length > 0 ? " The other folder: " + LinkedTo : "");
                case Kind.FolderMissing: return "DeepSeek Harness has the video tools from a folder that is gone. Was the DSHProxy folder moved? " + Repair() + (LinkedTo.Length > 0 ? " The folder that is gone: " + LinkedTo : "");
                case Kind.NotInstalled: return "The video tools are not installed in DeepSeek Harness. " + Repair();
                case Kind.NeverOpened: return "DeepSeek Harness has not been opened yet, so the video tools cannot be installed. " + Remedy();
                case Kind.NotFound: return "DeepSeek Harness was not found on this computer, so the video tools cannot be installed.";
                default: return "Could not read whether the video tools are installed in DeepSeek Harness: " + Sentence(Reason);
            }
        }

        // What puts it right, for a state an Apply can put right.
        private string Repair()
        {
            var does = State == Kind.NotInstalled ? "installs them." : "points them at this DSHProxy folder.";
            if (Planned == Plan.Cannot) return ApplyName + " cannot do that from here: " + Sentence(Reason.Length > 0 ? Reason : "DSHProxy did not say why.");
            return ApplyName + ", at the top of the window, " + does;
        }

        private static string Sentence(string text)
        {
            return text.Length == 0 || text.EndsWith(".", StringComparison.Ordinal) || text.EndsWith("\u2026", StringComparison.Ordinal) ? text : text + ".";
        }

        // What the person does about a DeepSeek Harness that is missing or was never opened.
        private string Remedy()
        {
            if (State == Kind.NotFound) return "Install DeepSeek Harness, open it once and quit it, then press " + ApplyName + " again.";
            if (State == Kind.NeverOpened) return "Open DeepSeek Harness once, quit it, then press " + ApplyName + " again.";
            return "";
        }

        // ----- the checklist an Apply asks with -----

        public List<SetupLine> ConfirmLines()
        {
            var lines = new List<SetupLine>();
            if (State == Kind.Unreadable) lines.Add(new SetupLine(SetupMark.Note, "DeepSeek Harness could not be checked.", Sentence(Reason)));
            else if (!HarnessFound) lines.Add(new SetupLine(SetupMark.Cannot, "DeepSeek Harness was not found on this computer.", ""));
            else if (!ProfileExists) lines.Add(new SetupLine(SetupMark.Cannot, "DeepSeek Harness is installed, but has not been opened yet.", ""));
            else lines.Add(new SetupLine(SetupMark.Done, "DeepSeek Harness is installed and has been opened once.", ""));
            lines.Add(new SetupLine(SetupMark.ToDo, "The chat routes will be written into every DeepSeek Harness profile.", "Each profile is backed up first.\nNothing else in it is changed."));
            lines.Add(ToolsPlan());
            lines.Add(new SetupLine(SetupMark.ToDo, (Planned == Plan.InstallAfterQuit ? "Start DeepSeek Harness again afterwards." : "Restart DeepSeek Harness afterwards.") + " DSHProxy does not do that for you.", ""));
            return lines;
        }

        private SetupLine ToolsPlan()
        {
            var after = Planned == Plan.InstallAfterQuit;
            const string open = "DeepSeek Harness is open now.\nYou will be asked to quit it, and you can skip that step.";
            switch (Planned)
            {
                case Plan.Nothing:
                    if (State == Kind.Installed) return new SetupLine(SetupMark.Done, "The video tools are already installed.", "");
                    return new SetupLine(SetupMark.Done, "The video tools are installed, but switched off in DeepSeek Harness.", "They are left off.\nYou can switch them on in DeepSeek Harness under Plugins.");
                case Plan.Unknown:
                    return new SetupLine(SetupMark.Note, "The video tools could not be checked, so they are left as they are.", "");
                case Plan.Cannot:
                    var why = Reason.Length > 0 ? Sentence(Reason) : State == Kind.NotFound || State == Kind.NeverOpened ? "" : "DSHProxy did not say why.";
                    var remedy = Remedy();
                    return new SetupLine(SetupMark.Cannot, "The video tools cannot be installed.", why + (why.Length > 0 && remedy.Length > 0 ? "\n" : "") + remedy);
                default:
                    if (State == Kind.NotInstalled)
                        return new SetupLine(SetupMark.ToDo, after ? "The video tools will be installed after you quit DeepSeek Harness." : "The video tools will be installed in DeepSeek Harness.", after ? open : "");
                    var from = (State == Kind.FolderMissing ? "DeepSeek Harness has them from a folder that is gone:\n" : "DeepSeek Harness has them from another folder:\n") + LinkedTo;
                    return new SetupLine(SetupMark.ToDo, "The video tools will be pointed at this DSHProxy folder" + (after ? " after you quit DeepSeek Harness." : "."), from + (after ? "\n" + open : ""));
            }
        }

        // ----- what an Apply says when it has ended -----

        public sealed class Result
        {
            public string Heading;
            public List<SetupLine> Lines = new List<SetupLine>();
            // The folder a button copies, for installing by hand; null when there is nothing to copy.
            public string CopyPath;
        }

        // `applied`: what `dsh apply` printed. `install`: what the install
        // answered, when it was run. `folder`: this DSHProxy's video tools.
        public Result Summary(string applied, Outcome outcome, Install install, string folder)
        {
            var result = new Result();
            var said = Shown(applied);
            result.Lines.Add(new SetupLine(SetupMark.Done, said.Length > 0 ? "The chat routes were applied. DSHProxy reported:" : "The chat routes were applied.", said));
            const string restart = "If anything above was updated, restart DeepSeek Harness so it uses the change.";
            var byHand = false;
            if (outcome == Outcome.Installed)
            {
                result.Heading = "DeepSeek Harness is set up";
                result.Lines.Add(new SetupLine(SetupMark.Done, "The video tools are installed in DeepSeek Harness.", install == null ? "" : install.Message));
                result.Lines.Add(new SetupLine(SetupMark.ToDo, "Start DeepSeek Harness again.", ""));
            }
            else if (outcome == Outcome.Failed)
            {
                result.Heading = "The video tools were not installed";
                var detail = install == null ? "" : install.Message;
                if (install != null && install.Log.Length > 0) detail += (detail.Length > 0 ? "\n" : "") + "More is in this file:\n" + install.Log;
                result.Lines.Add(new SetupLine(SetupMark.Cannot, "The video tools were not installed.", detail));
                byHand = true;
            }
            else if (outcome == Outcome.Skipped)
            {
                result.Heading = "The video tools were not installed";
                result.Lines.Add(new SetupLine(SetupMark.Note, "The video tools were not installed, because you skipped that step.", ""));
                result.Lines.Add(new SetupLine(SetupMark.ToDo, "To install them, quit DeepSeek Harness and press " + ApplyName + " again.", ""));
                result.Lines.Add(new SetupLine(SetupMark.ToDo, restart, ""));
            }
            else if (Planned == Plan.Nothing && State == Kind.Installed)
            {
                result.Heading = "DeepSeek Harness is set up";
                result.Lines.Add(new SetupLine(SetupMark.Done, "The video tools were already installed. Nothing was changed for them.", ""));
                result.Lines.Add(new SetupLine(SetupMark.ToDo, restart, ""));
            }
            else if (Planned == Plan.Nothing)
            {
                result.Heading = "The video tools were left switched off";
                result.Lines.Add(new SetupLine(SetupMark.Note, "The video tools are installed, but switched off in DeepSeek Harness. They were left off.", "You can switch them on in DeepSeek Harness under Plugins."));
                result.Lines.Add(new SetupLine(SetupMark.ToDo, restart, ""));
            }
            else if (Planned == Plan.Unknown)
            {
                result.Heading = "The video tools were not checked";
                result.Lines.Add(new SetupLine(SetupMark.Note, "The video tools could not be checked. Nothing was installed.", Sentence(Reason)));
                result.Lines.Add(new SetupLine(SetupMark.ToDo, restart, ""));
                result.Lines.Add(new SetupLine(SetupMark.ToDo, "Press " + ApplyName + " again later to check the video tools.", ""));
            }
            else
            {
                result.Heading = "The video tools were not installed";
                var remedy = Remedy();
                result.Lines.Add(new SetupLine(SetupMark.Cannot, "The video tools were not installed.", Reason.Length > 0 ? Sentence(Reason) : State == Kind.NotFound ? "DeepSeek Harness was not found on this computer." : State == Kind.NeverOpened ? "DeepSeek Harness has not been opened yet." : "DSHProxy did not say why."));
                if (remedy.Length > 0)
                {
                    result.Lines.Add(new SetupLine(SetupMark.ToDo, remedy, ""));
                    result.Lines.Add(new SetupLine(SetupMark.ToDo, restart, ""));
                }
                else byHand = true;
            }
            if (byHand)
            {
                // DeepSeek Harness is closed here: an install was tried, or
                // could have been. Starting it also loads the chat routes.
                result.Lines.Add(new SetupLine(SetupMark.ToDo, "To install them by hand, start DeepSeek Harness, open Plugins > Add plugin and choose this folder:", folder ?? ""));
                result.CopyPath = string.IsNullOrEmpty(folder) ? null : folder;
            }
            return result;
        }

        // What `dsh apply` printed, as much of it as a dialog holds. All of it is in the log.
        private static string Shown(string applied)
        {
            var lines = new List<string>();
            foreach (var raw in (applied ?? "").Replace("\r", "").Split('\n'))
            {
                var line = Clean(raw, 200);
                if (line.Length > 0) lines.Add(line);
            }
            if (lines.Count > 10)
            {
                var more = lines.Count - 9;
                lines.RemoveRange(9, more);
                lines.Add("And " + more.ToString(CultureInfo.InvariantCulture) + " more lines, on the Log page.");
            }
            return string.Join("\n", lines.ToArray());
        }

        // A made-up answer for a preview window, in the shape the command
        // line prints: a first Apply, with DeepSeek Harness closed.
        public const string Sample = "{\"harness\":\"found\",\"harnessRunning\":false,\"profile\":\"desktop\",\"profileExists\":true,\"bundle\":\"not-installed\","
            + "\"folder\":\"C:\\\\Sample\\\\DSHProxy\\\\integrations\\\\dsh-video\",\"linkedTo\":null,\"version\":null,\"canInstall\":true,\"canInstallAfterQuit\":false,\"reason\":\"\"}";
    }
}
