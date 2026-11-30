// KitChecks, 12. The sheet flow: who may show and clear a sheet while the Apply task runs
// (docs/work/0034-mac-sheet-flow/spec.md). Run from main.swift.
//
// These checks first ran red against PlainSheet, the old rule — one optional id that the task, a decision
// and the person all wrote, with no owner — as `AppStore.sheet` had it. See the S1 report for that run.
import DSHProxyKit
import Foundation

@MainActor func checkSheetFlow() async {
    await check("Sheet flow: the task replaces only its own sheet, never one the person opened") {
        var flow = SheetFlow()
        try expect(flow.show("apply-busy", by: .task), "the task shows over an empty screen")
        try expect(flow.show("apply-result", by: .task), "the task replaces its own busy sheet with its result")
        try expect(flow.show("add", by: .person), "the person may always show")
        try expect(!flow.show("harness-wait", by: .task), "the task's next step cannot replace the person's sheet")
        try expectEqual(flow.current, SheetFlow.Shown(id: "add", by: .person), "the person's sheet is still up")
        try expect(!flow.show("apply-result", by: .task), "the task cannot show its result over the person's sheet either")
    }

    await check("Sheet flow: a decision shows over the task's sheet, not the person's, and its yes leaves the sheet to the task") {
        var flow = SheetFlow()
        try expect(flow.show("apply-busy", by: .task), "the task's busy sheet")
        try expect(flow.show("harness-wait", by: .decision), "a decision replaces the task's busy sheet")
        flow.handToTask("harness-wait")
        try expect(flow.show("installing", by: .task), "the task's next step replaces the sheet the decision left")

        var declined = SheetFlow()
        try expect(declined.show("add", by: .person), "the person's sheet")
        try expect(!declined.show("harness-wait", by: .decision), "a decision cannot replace the person's sheet")
        try expectEqual(declined.current, SheetFlow.Shown(id: "add", by: .person), "the person's sheet is still up")
    }

    await check("Sheet flow: a decision's yes hands over only its own sheet, never one the person opened over it") {
        var flow = SheetFlow()
        try expect(flow.show("checklist", by: .decision), "the decision's sheet")
        flow.observe(onScreen: "add")
        flow.handToTask("checklist")
        try expectEqual(flow.current, SheetFlow.Shown(id: "add", by: .person), "the person's sheet is still the person's after the decision's yes")

        var own = SheetFlow()
        try expect(own.show("checklist", by: .decision), "the decision's sheet")
        own.handToTask("checklist")
        try expectEqual(own.current, SheetFlow.Shown(id: "checklist", by: .task), "its own sheet goes to the task")
    }

    await check("Sheet flow: closing the person's sheet lets the task show again; a stale dismiss does nothing") {
        var flow = SheetFlow()
        try expect(flow.show("apply-busy", by: .task), "the task's busy sheet")
        try expect(flow.show("add", by: .person), "the person's sheet over it")
        flow.dismiss("apply-busy")
        try expectEqual(flow.current, SheetFlow.Shown(id: "add", by: .person), "a dismissal for the sheet underneath does not close the person's")
        flow.dismiss("add")
        try expectEqual(flow.current, nil, "the person's own dismissal closes it")
        try expect(flow.show("apply-result", by: .task), "the task shows again once the screen is free")
    }

    await check("Sheet flow: a decision's no clears only its own sheet, never the person's that replaced it") {
        var flow = SheetFlow()
        try expect(flow.show("apply", by: .decision), "the Apply checklist")
        try expect(flow.show("add", by: .person), "the person over it")
        flow.dismiss("apply")
        try expectEqual(flow.current, SheetFlow.Shown(id: "add", by: .person), "the answer did not close the person's sheet")
        flow.dismiss("add")
        try expectEqual(flow.current, nil, "only the person's own dismissal closes their sheet")
    }

    await check("Sheet flow: a sheet that appeared outside the flow belongs to the person") {
        var flow = SheetFlow()
        flow.observe(onScreen: "add")   // written directly, as every non-Apply sheet site still does
        try expectEqual(flow.current, SheetFlow.Shown(id: "add", by: .person), "an outside sheet is the person's")
        try expect(!flow.show("apply-busy", by: .task), "the task does not replace a sheet it did not show")
        flow.observe(onScreen: nil)
        try expect(flow.show("apply-busy", by: .task), "the task shows once that sheet is gone")
    }
}
