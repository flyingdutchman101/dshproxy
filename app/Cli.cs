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
    // Runs the DSHProxy command line.
    internal sealed class Cli
    {
        public readonly string Root;
        public readonly string Node;

        public Cli(string root, string node)
        {
            Root = root;
            Node = node;
        }

        public static string FindRoot()
        {
            var dir = new DirectoryInfo(AppDomain.CurrentDomain.BaseDirectory);
            while (dir != null)
            {
                if (File.Exists(Path.Combine(dir.FullName, "bin", "dshproxy.js"))) return dir.FullName;
                dir = dir.Parent;
            }
            return null;
        }

        public static string FindNode()
        {
            var candidates = new List<string>();
            var path = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (var part in path.Split(';'))
            {
                if (part.Trim().Length > 0) candidates.Add(Path.Combine(part.Trim(), "node.exe"));
            }
            candidates.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"));
            foreach (var candidate in candidates)
            {
                try { if (File.Exists(candidate)) return candidate; } catch (ArgumentException) { }
            }
            return null;
        }

        // The child splits its command line by the CommandLineToArgvW rules:
        // a backslash stands for itself unless a quote follows the run it is
        // in. So the backslashes before a quote, and those before the closing
        // quote, are doubled; otherwise the child would read \" as a quote.
        private static string Quote(string arg)
        {
            if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return arg;
            var quoted = new StringBuilder("\"");
            var backslashes = 0;
            foreach (var c in arg)
            {
                if (c == '\\') { backslashes++; continue; }
                quoted.Append('\\', c == '"' ? backslashes * 2 + 1 : backslashes);
                quoted.Append(c);
                backslashes = 0;
            }
            quoted.Append('\\', backslashes * 2);
            return quoted.Append('"').ToString();
        }

        private ProcessStartInfo Info(string[] args)
        {
            return Info(Path.Combine(Root, "bin", "dshproxy.js"), args);
        }

        // Node running one script of the DSHProxy folder, hidden, with its
        // standard streams in this program's hands.
        private ProcessStartInfo Info(string script, string[] args)
        {
            var parts = new List<string> { Quote(script) };
            foreach (var arg in args) parts.Add(Quote(arg));
            return new ProcessStartInfo(Node, string.Join(" ", parts.ToArray()))
            {
                WorkingDirectory = Root,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                RedirectStandardInput = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8
            };
        }

        public sealed class Result
        {
            public int Code;
            public string Out;
            public string Err;
        }

        // Runs a command to completion. `input` is written to standard input,
        // which is how API keys are passed: never on the command line.
        public Result Run(string[] args, string input, int timeoutMs)
        {
            return Run(Info(args), input, timeoutMs);
        }

        private static Result Run(ProcessStartInfo info, string input, int timeoutMs)
        {
            using (var process = Process.Start(info))
            {
                var output = process.StandardOutput.ReadToEndAsync();
                var errors = process.StandardError.ReadToEndAsync();
                if (input != null) process.StandardInput.Write(input);
                process.StandardInput.Close();
                if (!process.WaitForExit(timeoutMs))
                {
                    // Node and every process it started: a child left behind
                    // would keep running after the command has given up.
                    ProcessTree.Kill(process);
                    return new Result { Code = -1, Out = "", Err = "The command did not finish in time." };
                }
                return new Result { Code = process.ExitCode, Out = output.Result, Err = errors.Result };
            }
        }

        // Starts a command and hands its process over, for one that waits and
        // can be cancelled.
        public Process Start(string[] args)
        {
            return Process.Start(Info(args));
        }

        // Starts the long-running gateway, hidden.
        public Process StartHidden(string[] args)
        {
            var info = Info(args);
            info.RedirectStandardInput = false;
            return Process.Start(info);
        }

        // The separate Krea helper. It is started directly, never through
        // dshproxy.js: the sign-in it keeps stays out of the routing command
        // line, and out of this program.
        private string KreaScript
        {
            get { return Path.Combine(Root, "bin", "dshproxy-krea.js"); }
        }

        // Runs a short helper command (status, logout) to its end.
        public Result RunKrea(string[] args, int timeoutMs)
        {
            return Run(Info(KreaScript, args), null, timeoutMs);
        }

        // Starts a helper command that waits (login) and hands the process over.
        public Process StartKrea(string[] args)
        {
            return Process.Start(Info(KreaScript, args));
        }
    }
}
