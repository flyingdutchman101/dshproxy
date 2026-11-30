// What the pages show for the tables Node owns: Models-page reasons, service
// names, limit thresholds, API catalog names, video route labels, units and
// companies, routing presets and the voice models. Node sends them in
// `dshproxy status --json` (its `display` object, built by src/display.js) and
// in `dshproxy voice list`; this class only looks them up, so the app holds no
// copy that could drift from Node's. Every reader is static, so a test can call
// it without a window (test/p3-windows-contract.test.js).
//
// An answer without `display` (an older checkout) or without an entry gets the
// raw key or code, as the fallback branches of the old tables did, and never an
// exception. Built with the C# compiler that ships with Windows: C# 5 only.

using System;
using System.Collections;
using System.Collections.Generic;

namespace DSHProxy
{
    internal static class DisplayContract
    {
        // The levels of a limit, from display.limits. Theme.ForLevel colours them.
        public const string Ok = "ok";
        public const string Low = "low";
        public const string Critical = "critical";

        // The app's own sentence for a route Node gives no unit for.
        private const string UnknownUnits = "units not known to this app";

        // The `display` object of a decoded `status --json` answer (or of any
        // object holding one, such as the committed fixture). Empty when absent.
        public static Dictionary<string, object> Of(Dictionary<string, object> status)
        {
            return Json.Obj(Json.Get(status, "display"));
        }

        // The same, from the text of the answer. Text that is not a JSON object
        // gives an empty contract, so every lookup falls back to the raw key.
        public static Dictionary<string, object> Parse(string json)
        {
            try { return Of(Json.Obj(Json.Serializer.DeserializeObject(json ?? ""))); }
            catch (ArgumentException) { return new Dictionary<string, object>(); }
            catch (InvalidOperationException) { return new Dictionary<string, object>(); }
        }

        // A string at map[key], or the fallback when there is none.
        private static string Text(Dictionary<string, object> map, string key, string fallback)
        {
            var value = Json.Get(map, key) as string;
            return value ?? fallback;
        }

        private static Dictionary<string, object> Part(Dictionary<string, object> map, params string[] path)
        {
            var part = map;
            foreach (var key in path) part = Json.Obj(Json.Get(part, key));
            return part;
        }

        // ---------- Models page ----------

        // The Status cell of a model row: display.reasons[code], else the code.
        public static string Reason(Dictionary<string, object> display, string code)
        {
            return Text(Part(display, "reasons"), code ?? "", code ?? "");
        }

        // The Service cell: display.services[account].name, else the account key.
        public static string ServiceName(Dictionary<string, object> display, string account)
        {
            return Text(Part(display, "services", account ?? ""), "name", account ?? "");
        }

        // The line under a sign-in tile: display.services[key].description,
        // else "" (the tile then shows its label alone).
        public static string ServiceDescription(Dictionary<string, object> display, string key)
        {
            return Text(Part(display, "services", key ?? ""), "description", "");
        }

        // ---------- limits ----------

        // Critical when strictly less than display.limits.criticalBelow per
        // cent is left, low when strictly less than lowBelow, else ok. With no
        // threshold from Node a limit is never coloured as low.
        public static string LimitLevel(Dictionary<string, object> display, double left)
        {
            var limits = Part(display, "limits");
            if (left < Json.Num(limits, "criticalBelow", double.NegativeInfinity)) return Critical;
            if (left < Json.Num(limits, "lowBelow", double.NegativeInfinity)) return Low;
            return Ok;
        }

        // ---------- API catalog ----------

        // The guidance sentence of a catalog status, from
        // display.apiCatalog.status. A status Node's sentences do not name is
        // refused (null), as it always was. Only when the answer has no
        // sentences at all (an older checkout) is the raw status shown.
        public static string Guidance(Dictionary<string, object> display, string status)
        {
            if (string.IsNullOrEmpty(status)) return null;
            var sentences = Json.Get(Part(display, "apiCatalog"), "status") as Dictionary<string, object>;
            if (sentences == null) return status;
            return Json.Get(sentences, status) as string;
        }

        // The Via (API) cell: display.apiCatalog.providers[provider], else the key.
        public static string ProviderName(Dictionary<string, object> display, string provider)
        {
            return Text(Part(display, "apiCatalog", "providers"), provider ?? "", provider ?? "");
        }

        // A publisher's name: display.apiCatalog.publishers.names[key], else the fallback.
        public static string PublisherName(Dictionary<string, object> display, string key, string fallback)
        {
            return Text(Part(display, "apiCatalog", "publishers", "names"), key ?? "", fallback);
        }

        // The cells Model, Publisher and Via (API) of one catalog row. Which
        // publisher a model has is the app's rule; the names are Node's.
        public static string[] ApiNames(Dictionary<string, object> display, string provider, string id)
        {
            string model = id.StartsWith(provider + "/", StringComparison.Ordinal) ? id.Substring(provider.Length + 1) : id;
            string via = ProviderName(display, provider), publisher = PublisherName(display, provider, "Unknown");
            if (provider == "openrouter")
            {
                int slash = model.IndexOf('/'); publisher = "Unknown";
                if (slash > 0)
                {
                    string space = model.Substring(0, slash); model = model.Substring(slash + 1);
                    string key = Text(Part(display, "apiCatalog", "publishers", "openRouterAliases"), space, space);
                    publisher = PublisherName(display, key, key);
                }
            }
            else if (provider == "qwen") publisher = model.StartsWith("glm-", StringComparison.Ordinal) ? PublisherName(display, "zai", "zai") : model.StartsWith("deepseek-", StringComparison.Ordinal) ? PublisherName(display, "deepseek", "deepseek") : model.StartsWith("qwen", StringComparison.Ordinal) ? PublisherName(display, "alibaba", "alibaba") : "Unknown";
            else if (provider == "gemini") publisher = PublisherName(display, "google", "google");
            return new[] { model, publisher, via };
        }

        // ---------- video ----------

        private static Dictionary<string, object> RouteInfo(Dictionary<string, object> display, string route)
        {
            return Part(display, "video", "routeInfo", route ?? "");
        }

        // The label of a billing route: display.video.routeInfo[route].label, else the route.
        public static string RouteLabel(Dictionary<string, object> display, string route)
        {
            return Text(RouteInfo(display, route), "label", route ?? "");
        }

        // The label of a route with its exact name, which is what is saved.
        public static string RouteName(Dictionary<string, object> display, string route)
        {
            var label = RouteLabel(display, route);
            return label == route ? route : label + " \u00B7 " + route;
        }

        // What a route bills in: the label of its unit in display.units. The
        // app never converts between them.
        public static string Units(Dictionary<string, object> display, string route)
        {
            var units = Part(display, "units");
            var unit = Json.Get(RouteInfo(display, route), "unit") as string;
            var label = unit == null ? null : Json.Get(units, unit) as string;
            return label ?? Text(units, "unknown", UnknownUnits);
        }

        // The company behind a video model, or "" when Node names none.
        public static string Company(Dictionary<string, object> display, string model)
        {
            return Text(Part(display, "video", "models", model ?? ""), "company", "");
        }

        // ---------- routing presets ----------

        // The presets of a decoded `status --json` answer (routing.presets), in
        // Node's order: each its name (what is sent back) and its label (what
        // the button says). A preset without a name is left out; one without
        // a label is named by its name.
        public static List<KeyValuePair<string, string>> Presets(Dictionary<string, object> status)
        {
            var presets = new List<KeyValuePair<string, string>>();
            foreach (var item in Json.Arr(Json.Get(Json.Obj(Json.Get(status, "routing")), "presets")))
            {
                var preset = Json.Obj(item);
                var name = Json.Get(preset, "name") as string;
                if (string.IsNullOrEmpty(name)) continue;
                presets.Add(new KeyValuePair<string, string>(name, Text(preset, "label", name)));
            }
            return presets;
        }

        // ---------- voice ----------

        // The `voice` subcommands this app knows how to send.
        private static readonly HashSet<string> VoiceOperations = new HashSet<string>(StringComparer.Ordinal) { "tts", "transcribe", "live", "change" };

        // The voice models of a `dshproxy voice list` answer, in Node's order:
        // each its ID and its operation, the words the command line takes. The
        // rule of the macOS app (DSHProxyKit/VoiceRequest.swift): a model Node
        // marks as not supported, whose operation this app cannot send, or
        // whose ID is not a plain token or already listed, is left out; one bad
        // entry is skipped, not fatal. An answer that is not JSON, has no list
        // or leaves no model is refused (FormatException).
        public static List<KeyValuePair<string, string>> VoiceModels(string json)
        {
            object parsed;
            try { parsed = Json.Serializer.DeserializeObject(json ?? ""); }
            catch (ArgumentException) { throw new FormatException("DSHProxy did not answer with JSON."); }
            catch (InvalidOperationException) { throw new FormatException("DSHProxy did not answer with JSON."); }
            var list = Json.Get(parsed as Dictionary<string, object>, "models");
            if (!(list is object[]) && !(list is ArrayList)) throw new FormatException("The answer has no list of voice models.");
            var models = new List<KeyValuePair<string, string>>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var item in Json.Arr(list))
            {
                var entry = item as Dictionary<string, object>;
                if (entry == null) continue;
                var id = Json.Get(entry, "id") as string;
                var operation = Json.Get(entry, "operation") as string;
                if (!VideoSettings.IsName(id) || operation == null || !VoiceOperations.Contains(operation) || !Json.Bool(entry, "supported") || seen.Contains(id)) continue;
                seen.Add(id);
                models.Add(new KeyValuePair<string, string>(id, operation));
            }
            if (models.Count == 0) throw new FormatException("The answer lists no voice model.");
            return models;
        }

        // Whether the Voice page shows its note on medical use for a model:
        // when `medical` is one of the underscore-separated parts of its ID, as
        // on macOS. Node's list has no field for it.
        public static bool IsMedical(string id)
        {
            return Array.IndexOf((id ?? "").Split('_'), "medical") >= 0;
        }
    }
}
