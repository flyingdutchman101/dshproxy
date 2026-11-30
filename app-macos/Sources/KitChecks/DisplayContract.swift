// KitChecks, 8. The display contract (docs/work/0029-display-contracts/spec.md, V1-V5). Run from main.swift; see KIT.md.
import DSHProxyKit
import Foundation

/// One chat model, read from a status as the app reads it.
func chatModel(account: String = "claude", reason: String = "known") throws -> ChatModel {
    guard let model = FullStatus.parse(try jsonText(["modelList": [["id": "m", "account": account, "reason": reason, "offered": true]]]))?.models.first else {
        throw CheckFailure(description: "no model read")
    }
    return model
}

/// Every value the app takes from `display`, read the app's way, for one fixture.
func contractValues(_ shown: DisplayContract) throws -> [String] {
    var model = try chatModel()
    var values: [String] = []
    for reason in ["new", "known", "switched on", "switched off", "older generation", "retired", "not a chat model", "not in the catalog"] {
        model.reason = reason
        values.append(model.statusText(shown))
    }
    for account in ["claude", "codex", "antigravity", "kimi"] {
        model.account = account
        values.append(model.serviceLabel(shown) + " / " + LoginProvider(key: account, label: "").details(shown))
    }
    return values
}

@MainActor func checkDisplayContract() async {
    await check("Display contract: Node's fixture -> reasons, services, limit levels (V1), API catalog names (V2), video (V4), voice order (V5)") {
        let fixture = try contractFixture()
        let shown = try contractDisplay()
        try expectEqual(try contractValues(shown), [
            "NEW \u{B7} found automatically", "Offered", "Offered (you switched it on)", "Off (you switched it off)", "Hidden: older generation",
            "Hidden: no longer served", "Hidden: not a chat model", "Hidden: no details known",
            "Claude / Claude Pro or Max. Opens claude.ai.", "ChatGPT / ChatGPT Plus or Pro. Opens chatgpt.com.",
            "Gemini (Google) / Google AI Pro or Ultra. Opens accounts.google.com.", "Kimi / Kimi Code. You type a short code on kimi.com."], "reasons and services")
        var odd = try chatModel(account: "later", reason: "a code Node adds later")
        try expectEqual(odd.statusText(shown), "a code Node adds later", "unknown reason shown raw")
        try expectEqual(odd.serviceLabel(shown), "later", "unknown service shown raw")
        odd.reason = "retired"
        try expectEqual(odd.statusText(shown), "Hidden: no longer served", "retired")

        // V1: amber when less than 30 % is left, red when less than 10 %; exactly 30.0 and 10.0 do not turn.
        try expectEqual([9.9, 10.0, 29.9, 30.0].map { shown.level(left: $0) }, [.critical, .low, .low, .ok], "levels at the thresholds")
        let windows = LimitsReport.parse(try jsonObject(#"{"accounts":[{"windows":[{"title":"A","leftPercent":9.9},{"title":"B","leftPercent":10},{"title":"C","leftPercent":29.9},{"title":"D","leftPercent":30}]}]}"#)).accounts[0].windows
        try expectEqual(windows.map { $0.level(shown) }, [.critical, .low, .low, .ok], "the windows' levels")

        // V2: Via (API) is Node's provider label; publishers and guidance are Node's too.
        let rows = try APICatalog.parse(["models": [
            ["id": "moonshot/kimi-k3", "provider": "moonshot", "status": "ready", "regions": []],
            ["id": "zai/glm-5.3", "provider": "zai", "status": "needsKey", "regions": []],
            ["id": "mistral/mistral-large", "provider": "mistral", "status": "otherRegion", "regions": []],
            ["id": "openrouter/moonshotai/kimi-k3", "provider": "openrouter", "status": "catalogOnly", "regions": []],
            ["id": "qwen/qwen4-max", "provider": "qwen", "status": "ready", "regions": []],
            ["id": "gemini/gemini-4-pro", "provider": "gemini", "status": "ready", "regions": []],
            ["id": "custom/thing", "provider": "custom", "status": "ready", "regions": []]] as [[String: Any]], "warnings": []])
        try expectEqual(rows.models.map { $0.via(shown) }, ["Kimi API (Moonshot)", "GLM (Z.ai)", "Mistral (EU)", "OpenRouter", "Qwen Cloud", "Google Gemini API", "custom"], "provider names")
        try expectEqual(rows.models.map { $0.publisher(shown) }, ["Moonshot AI", "Z.ai", "Mistral AI", "Moonshot AI", "Alibaba", "Google", nil], "publishers")
        try expectEqual(rows.models.prefix(4).map { $0.status.guidance(shown) }, ["Ready — available with the current configuration", "Needs key — add an API key for this provider in API Keys",
                                                                               "Other region — configure this provider for a listed region", "Catalog only — not currently available to route"], "guidance")
        try expect(rows.models[0].matches("Kimi API", shown), "search finds Node's provider name")

        // V4: the company only where Node names one; route labels and units from Node.
        guard case .success(let video) = VideoSettings.parse(try jsonText(fixture["videoSettings"])) else { throw CheckFailure(description: "video settings did not parse") }
        try expectEqual(video.map { shown.company(model: $0.id) ?? "\u{2014}" },
                        ["ByteDance", "ByteDance", "MiniMax", "Alibaba", "Black Forest Labs", "ByteDance", "ByteDance", "\u{2014}", "\u{2014}", "Creatify", "\u{2014}"], "companies")
        try expectEqual(["ByteDance", "Alibaba", "MiniMax", "Black Forest Labs"].map { VideoSettings.logo(company: $0) }, ["bytedance", "alibaba", "minimax", "blackforestlabs"], "logo names")
        try expectEqual(video[0].routes.map { shown.routeLabel($0) }, ["VideoRouter", "KovAPI", "ElevenLabs", "Krea workspace"], "route labels")
        try expectEqual(video[0].routes.map { shown.units(route: $0) }, ["US dollars", "US dollars", "units not known to this app", "workspace compute units"], "billed in")
        try expectEqual(shown.units(route: "callirra"), "plan credits", "plan credits")

        // V5: the voice models in Node's order, each with its operation from the list.
        guard case .success(let voices) = VoiceModels.parse(try jsonText(fixture["voiceList"])) else { throw CheckFailure(description: "voice list did not parse") }
        let nodeOrder = ((fixture["voiceList"] as? [String: Any])?["models"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
        try expectEqual(nodeOrder.count, 8, "the fixture's voice models")
        try expectEqual(voices.map(\.id), nodeOrder, "Node's order")
        try expectEqual(voices.map(\.operation), ["tts", "tts", "tts", "tts", "transcribe", "live", "transcribe", "change"], "operations")
    }

    await check("Display contract: the tolerant fixture (fields and a reason added later) decodes without failing") {
        let fixture = try contractFixture("display-contract-tolerant.json")
        let shown = try contractDisplay("display-contract-tolerant.json")
        try expectEqual(try contractValues(shown), try contractValues(try contractDisplay()), "same values as the plain fixture")
        try expectEqual(shown.reason("a reason added later"), "Hidden: a reason this reader does not know", "a reason Node added")
        try expectEqual([shown.limits?.lowBelow, shown.limits?.criticalBelow], [30, 10], "limits")
        try expectEqual(shown.routeLabel("krea"), "Krea workspace", "route with an added field")
        try expectEqual(shown.company(model: "wan-3.0"), "Alibaba", "model with an added field")
        try expectEqual(shown.apiProviders["moonshot"], "Kimi API (Moonshot)", "API catalog with an added field")
        try expectEqual(shown.publishers["moonshot"], "Moonshot AI", "publishers with an added field")
        guard case .success(let video) = VideoSettings.parse(try jsonText(fixture["videoSettings"])) else { throw CheckFailure(description: "video settings did not parse") }
        try expectEqual(video.count, 11, "video settings with added fields")
        guard case .success(let voices) = VoiceModels.parse(try jsonText(fixture["voiceList"])) else { throw CheckFailure(description: "voice list did not parse") }
        try expectEqual(voices.count, 8, "voice list with added fields")
    }

    await check("Display contract: no display -> raw keys and codes, nothing coloured; voice list failure -> one sentence, no model") {
        guard let status = FullStatus.parse(#"{"running":false,"modelList":[{"id":"m","account":"claude","reason":"older generation"}]}"#) else { throw CheckFailure(description: "parse gave nil") }
        let shown = status.display
        try expectEqual(shown, DisplayContract.none, "nothing read")
        try expectEqual(status.models[0].statusText(shown), "older generation", "raw reason")
        try expectEqual(status.models[0].serviceLabel(shown), "claude", "raw account")
        try expectEqual(LoginProvider(key: "claude", label: "Claude").details(shown), "", "no tile line")
        try expectEqual([5, 25].map { shown.level(left: $0) }, [.ok, .ok], "no thresholds, no colour")
        try expectEqual(shown.routeName("krea"), "krea", "raw route")
        try expectEqual(shown.units(route: "krea"), "units not known to this app", "units not known")
        try expectEqual(shown.company(model: "wan-3.0"), nil, "no company")
        let row = try APICatalog.parse(["models": [["id": "moonshot/kimi", "provider": "moonshot", "status": "ready", "regions": []]], "warnings": []]).models[0]
        try expectEqual([row.via(shown), row.publisher(shown) ?? "", row.status.guidance(shown)], ["moonshot", "moonshot", "ready"], "raw API catalog keys")
        // A `display` of the wrong shape is ignored, not a failed status.
        try expectEqual(FullStatus.parse(#"{"display":{"reasons":["x"],"limits":{"lowBelow":"30"},"video":7}}"#)?.display, DisplayContract.none, "odd display")

        guard case .failure(let why) = VoiceModels.read(code: 1, stdout: "", stderr: "DSHProxy: boom\n") else { throw CheckFailure(description: "a failed voice list gave models") }
        try expectEqual(why.description, "boom", "the command's own line")
        guard case .failure = VoiceModels.parse(#"{"models":[]}"#) else { throw CheckFailure(description: "an empty list gave models") }
        guard case .failure = VoiceModels.parse("nope") else { throw CheckFailure(description: "not JSON gave models") }
        try expectEqual(VoiceModels.unreadable, "DSHProxy could not list the voice models, so none is offered.", "the page's sentence")
        guard case .success(let some) = VoiceModels.parse(#"{"models":[{"id":"a_1","operation":"tts","supported":true},{"id":"b","operation":"dub","supported":true},{"id":"c","operation":"tts","supported":false}]}"#) else { throw CheckFailure(description: "parse failed") }
        try expectEqual(some.map(\.id), ["a_1"], "only models this app can send")
    }

    await check("Voice: the medical note is for a model with medical as one underscore-separated part of its ID, as on Windows") {
        let ids = ["scribe_v2_medical", "medical", "medical_v1", "scribe_v2_nonmedical", "scribe_medicalx", "scribe_v3"]
        try expectEqual(ids.map { VoiceModel(id: $0, name: "", operation: "transcribe").isMedical }, [true, true, true, false, false, false], "medical IDs")
    }
}
