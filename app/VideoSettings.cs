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
    // The desktop side of the video settings seam. The command line owns the
    // video settings and where they are kept; the app keeps none of its own. It
    // runs two commands and shows the JSON that either one prints:
    //
    //   dshproxy video settings                                     read
    //   dshproxy video settings set MODEL ROUTE enabled|disabled    write
    //   dshproxy video settings set MODEL none disabled             switch off, no route
    //
    //   {"models":[{"model":"...","enabled":false,"route":null,"routes":["..."]}]}
    //
    // `routes` are the billing routes DSHProxy allows for that model; `route`
    // is the one saved, or null when none is.
    internal static class VideoSettings
    {
        public sealed class Model
        {
            public string Id;
            public bool Enabled;
            // "" when no route is saved.
            public string Route;
            public List<string> Routes;

            // A saved route counts only if DSHProxy allows it for this model.
            public bool HasRoute
            {
                get { return Route.Length > 0 && Routes.Contains(Route); }
            }
        }

        public static string[] ReadCommand()
        {
            return new[] { "video", "settings" };
        }

        // Stands in for "no route" on the command line. It only ever switches a
        // model off: `set MODEL none disabled`. It is not a billing route, is
        // never offered as one, and can never be sent with `enabled`.
        public const string NoRoute = "none";

        public static string[] SetCommand(string model, string route, bool enabled)
        {
            if (!IsName(model) || !IsName(route)) throw new ArgumentException("Not a video model or route name.");
            if (enabled && route == NoRoute) throw new ArgumentException("A video model cannot be enabled without a billing route.");
            return new[] { "video", "settings", "set", model, route, enabled ? "enabled" : "disabled" };
        }

        // Switches off a model that has no usable route saved, leaving it with none.
        public static string[] DisableCommand(string model)
        {
            return SetCommand(model, NoRoute, false);
        }

        // Model and route names go on a command line, so they are plain
        // tokens: letters, digits, dot, dash and underscore, never an option.
        public static bool IsName(string value)
        {
            if (string.IsNullOrEmpty(value) || value.Length > 64) return false;
            for (var i = 0; i < value.Length; i++)
            {
                var c = value[i];
                var alnum = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9');
                if (!alnum && (i == 0 || (c != '.' && c != '-' && c != '_'))) return false;
            }
            return true;
        }

        // Reads the JSON either command prints. Anything that is not the
        // agreed shape is refused as a whole rather than half shown.
        public static List<Model> Parse(string json)
        {
            object parsed;
            try { parsed = Json.Serializer.DeserializeObject(json ?? ""); }
            catch (ArgumentException) { throw new FormatException("DSHProxy did not answer with JSON."); }
            catch (InvalidOperationException) { throw new FormatException("DSHProxy did not answer with JSON."); }
            var root = parsed as Dictionary<string, object>;
            var list = root == null ? null : Json.Get(root, "models");
            if (!(list is object[]) && !(list is ArrayList)) throw new FormatException("The answer has no list of video models.");
            var models = new List<Model>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var item in Json.Arr(list))
            {
                var entry = item as Dictionary<string, object>;
                var id = entry == null ? null : Json.Get(entry, "model") as string;
                if (!IsName(id) || !seen.Add(id)) throw new FormatException("The answer lists a video model without a usable, unique name.");
                var model = new Model { Id = id, Enabled = Json.Bool(entry, "enabled"), Routes = new List<string>() };
                foreach (var route in Json.Arr(Json.Get(entry, "routes")))
                {
                    var name = route as string;
                    // "none" is the stand-in for no route, never a route to choose.
                    if (IsName(name) && name != NoRoute && !model.Routes.Contains(name)) model.Routes.Add(name);
                }
                model.Route = Json.Str(Json.Get(entry, "route"));
                if (model.Route == NoRoute) model.Route = "";
                models.Add(model);
            }
            return models;
        }

        // The models a finished command reported, or null and why not.
        public static List<Model> Read(Cli.Result result, out string failure)
        {
            failure = null;
            if (result.Code != 0)
            {
                failure = Failure(result);
                return null;
            }
            try { return Parse(result.Out); }
            catch (FormatException error)
            {
                failure = error.Message;
                return null;
            }
        }

        // One line saying why a command failed.
        public static string Failure(Cli.Result result)
        {
            var text = (result.Err ?? "").Trim();
            if (text.Length == 0) return "The DSHProxy command ended with code " + result.Code.ToString(CultureInfo.InvariantCulture) + ".";
            var line = text.Split('\n')[0].Trim();
            if (line.StartsWith("DSHProxy: ", StringComparison.Ordinal)) line = line.Substring(10);
            return line.Length > 200 ? line.Substring(0, 199) + "\u2026" : line;
        }

        // The company logos in app/logos. Route labels, units and companies
        // are Node's (DisplayContract); only the pictures are the app's.
        public static readonly string[] CompanyLogos = { "alibaba", "minimax", "bytedance" };

        // The logo of a company Node names (display.video.models[id].company),
        // or "" when the app has none, and the company is shown in text alone.
        // The logo is the mark of the company, not a mark of the model.
        public static string CompanyLogo(string company)
        {
            var name = (company ?? "").ToLowerInvariant();
            return Array.IndexOf(CompanyLogos, name) >= 0 ? name : "";
        }

        // Made-up settings for a preview window, in the shape the command
        // line prints. Never read from, or written to, a real configuration.
        // One model is enabled without a route, so that state can be looked at too.
        public const string Sample = "{\"models\":["
            + "{\"model\":\"wan-3.0\",\"enabled\":true,\"route\":\"krea\",\"routes\":[\"videorouter\",\"videorouter-replicate\",\"kovapi\",\"krea\"]},"
            + "{\"model\":\"minimax-h3\",\"enabled\":true,\"route\":\"callirra\",\"routes\":[\"kovapi\",\"callirra\",\"krea\"]},"
            + "{\"model\":\"seedance-2.0\",\"enabled\":true,\"route\":null,\"routes\":[\"videorouter\",\"kovapi\",\"krea\"]},"
            + "{\"model\":\"seedance-2.5\",\"enabled\":false,\"route\":null,\"routes\":[\"videorouter\",\"kovapi\",\"krea\"]}]}";
    }

    // The saved API keys of the pay-per-use video providers, as `dshproxy
    // video key` reports and changes them. This program never sees a saved
    // key: `list` says only whether one is saved, and a new key is handed to
    // `set` on standard input and to nothing else.
    internal static class VideoKeys
    {
        public sealed class Provider
        {
            public string Id;
            public string Label;
            public string Variable;
            public List<string> Routes;
            public bool Saved;
            // False for a saved key that cannot be decrypted.
            public bool Readable;
            public bool InEnvironment;
        }

        public const int MaxLength = 512;

        public static string[] ListCommand()
        {
            return new[] { "video", "key", "list" };
        }

        // The provider is all that goes on the command line, and only as a
        // plain name. The key never does.
        public static string[] SetCommand(string provider)
        {
            if (!VideoSettings.IsName(provider)) throw new ArgumentException("Not a video key provider name.");
            return new[] { "video", "key", "set", provider };
        }

        public static string[] RemoveCommand(string provider)
        {
            if (!VideoSettings.IsName(provider)) throw new ArgumentException("Not a video key provider name.");
            return new[] { "video", "key", "remove", provider };
        }

        // Why a key is not sent to the command line at all, or null when it
        // can be. The rule and the sentences are the command line's own
        // (printable ASCII, at most 512 characters). It is checked here first
        // because the pipe to the command is not UTF-8: a character outside
        // the rule can arrive as another one, and a different key would be saved.
        public static string Refusal(string key)
        {
            if (string.IsNullOrEmpty(key)) return "No video API key was given. Nothing was saved.";
            if (key.Length > MaxLength) return "A video API key can be at most 512 characters. Nothing was saved.";
            foreach (var c in key)
            {
                if (c < 0x21 || c > 0x7E) return "A video API key cannot contain spaces, line breaks or anything else outside printable ASCII. Nothing was saved.";
            }
            return null;
        }

        private static Dictionary<string, object> Root(string json)
        {
            object parsed;
            try { parsed = Json.Serializer.DeserializeObject(json ?? ""); }
            catch (ArgumentException) { throw new FormatException("DSHProxy did not answer with JSON."); }
            catch (InvalidOperationException) { throw new FormatException("DSHProxy did not answer with JSON."); }
            var root = parsed as Dictionary<string, object>;
            if (root == null) throw new FormatException("DSHProxy did not answer with a JSON object.");
            return root;
        }

        // A provider's name as shown: short, printable ASCII.
        private static bool IsLabel(string value)
        {
            if (string.IsNullOrEmpty(value) || value.Length > 40 || value.Trim() != value) return false;
            foreach (var c in value) if (c < 0x20 || c > 0x7E) return false;
            return true;
        }

        // An environment variable name: capitals, digits and underscores.
        private static bool IsVariable(string value)
        {
            if (string.IsNullOrEmpty(value) || value.Length > 64) return false;
            for (var i = 0; i < value.Length; i++)
            {
                var c = value[i];
                if (!((c >= 'A' && c <= 'Z') || (i > 0 && ((c >= '0' && c <= '9') || c == '_')))) return false;
            }
            return true;
        }

        // Reads what `video key list` prints. Anything that is not the agreed
        // shape is refused as a whole: a state is shown as reported or not at all.
        public static List<Provider> Parse(string json)
        {
            var list = Json.Get(Root(json), "providers");
            if (!(list is object[]) && !(list is ArrayList)) throw new FormatException("The answer has no list of video key providers.");
            var providers = new List<Provider>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var item in Json.Arr(list))
            {
                var entry = item as Dictionary<string, object>;
                var id = entry == null ? null : Json.Get(entry, "provider") as string;
                if (!VideoSettings.IsName(id) || !seen.Add(id)) throw new FormatException("The answer lists a video key provider without a usable, unique name.");
                var label = Json.Get(entry, "label") as string;
                var variable = Json.Get(entry, "variable") as string;
                if (!IsLabel(label) || !IsVariable(variable)) throw new FormatException("The answer names a video key provider or its variable in a form this app does not show.");
                if (!(Json.Get(entry, "saved") is bool) || !(Json.Get(entry, "readable") is bool) || !(Json.Get(entry, "inEnvironment") is bool)) throw new FormatException("The answer does not say whether each video key is saved.");
                var provider = new Provider { Id = id, Label = label, Variable = variable, Routes = new List<string>(), Saved = Json.Bool(entry, "saved"), InEnvironment = Json.Bool(entry, "inEnvironment") };
                provider.Readable = provider.Saved && Json.Bool(entry, "readable");
                foreach (var route in Json.Arr(Json.Get(entry, "routes")))
                {
                    var name = route as string;
                    if (VideoSettings.IsName(name) && !provider.Routes.Contains(name)) provider.Routes.Add(name);
                }
                providers.Add(provider);
            }
            if (providers.Count == 0) throw new FormatException("The answer lists no video key provider.");
            return providers;
        }

        // The providers a finished `list` reported, or null and why not.
        public static List<Provider> Read(Cli.Result result, out string failure)
        {
            failure = null;
            if (result.Code != 0)
            {
                failure = VideoSettings.Failure(result);
                return null;
            }
            try { return Parse(result.Out); }
            catch (FormatException error)
            {
                failure = error.Message;
                return null;
            }
        }

        // Whether a finished `set` answered {"provider":P,"saved":true}.
        public static bool Saved(Cli.Result result, string provider)
        {
            if (result.Code != 0) return false;
            try
            {
                var root = Root(result.Out);
                return (Json.Get(root, "provider") as string) == provider && Json.Bool(root, "saved");
            }
            catch (FormatException) { return false; }
        }

        // What a finished `remove` answered: true when a key was removed,
        // false when none was saved, null when it did not answer as agreed.
        public static bool? Removed(Cli.Result result, string provider)
        {
            if (result.Code != 0) return null;
            try
            {
                var root = Root(result.Out);
                if ((Json.Get(root, "provider") as string) != provider || !(Json.Get(root, "saved") is bool) || Json.Bool(root, "saved") || !(Json.Get(root, "removed") is bool)) return null;
                return Json.Bool(root, "removed");
            }
            catch (FormatException) { return null; }
        }

        // No state says a key works: it is never checked against the provider.
        public static string State(Provider provider)
        {
            var text = !provider.Saved ? "Not saved" : provider.Readable ? "Saved" : "Saved, cannot be read: enter it again";
            return provider.InEnvironment ? text + " \u00B7 also set in the environment" : text;
        }

        public static string Units(Provider provider, Dictionary<string, object> display)
        {
            return DisplayContract.Units(display, provider.Routes.Count > 0 ? provider.Routes[0] : "");
        }

        // A sentence from the command line, for a status line or the log. The
        // command line never repeats a key; should it ever, the sentence is
        // dropped rather than shown.
        public static string Without(string text, string key)
        {
            if (string.IsNullOrEmpty(key) || (text ?? "").IndexOf(key, StringComparison.Ordinal) < 0) return text ?? "";
            return "DSHProxy refused, with a message that is not shown here because it repeats what was typed.";
        }

        // Made-up rows for a preview window, in the shape `video key list`
        // prints: one saved, one with the longest state there is, one not saved.
        // The rows read exactly as real ones do, so a preview shows whether
        // they fit; the line under the list says they are samples.
        public const string Sample = "{\"providers\":["
            + "{\"provider\":\"videorouter\",\"label\":\"VideoRouter\",\"variable\":\"VIDEOROUTER_API_KEY\",\"routes\":[\"videorouter\",\"videorouter-replicate\"],\"saved\":true,\"readable\":true,\"inEnvironment\":false},"
            + "{\"provider\":\"kovapi\",\"label\":\"KovAPI\",\"variable\":\"KOVAPI_API_KEY\",\"routes\":[\"kovapi\"],\"saved\":true,\"readable\":false,\"inEnvironment\":true},"
            + "{\"provider\":\"callirra\",\"label\":\"Callirra\",\"variable\":\"CALLIRRA_API_KEY\",\"routes\":[\"callirra\"],\"saved\":false,\"readable\":false,\"inEnvironment\":false}]}";
    }
}
