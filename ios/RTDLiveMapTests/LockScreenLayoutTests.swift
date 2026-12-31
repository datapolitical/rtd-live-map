import XCTest
import SwiftUI
import UIKit
#if canImport(RTDLiveMap)
@testable import RTDLiveMap

// The Live Activity's views are measured by iOS in another process, with no width to go by. A live-ticking Text can
// report an unbounded or not-a-number width there; a horizontally fixed row turns that into a size of NaN and the whole
// Lock Screen card is drawn blank. These tests ask the shared views for their ideal size the way that pass does and
// fail on a size that is not a finite number of reasonable width. The Lock Screen check (ios/lock-screen.sh) is the one
// that looks at the real Lock Screen; this one is the cheap, early version.
@MainActor
final class LockScreenLayoutTests: XCTestCase {
    private final class Sizes {
        var ideal = CGSize.zero      // asked for its own size
        var wide = CGSize.zero       // offered far more width than it can use
        var card = CGSize.zero       // offered the width of a Lock Screen card
    }

    // Reads the size a view asks for under three proposals, then lays it out in a card-wide space.
    private struct Probe: Layout {
        let sizes: Sizes

        func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
            guard let view = subviews.first else { return .zero }
            sizes.ideal = view.sizeThatFits(.unspecified)
            sizes.wide = view.sizeThatFits(ProposedViewSize(width: 10_000, height: nil))
            sizes.card = view.sizeThatFits(ProposedViewSize(width: 361, height: nil))
            return CGSize(width: 361, height: sizes.card.height.isFinite ? max(sizes.card.height, 1) : 100)
        }

        func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
            subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
        }
    }

    private func measure<Content: View>(_ content: Content) -> Sizes {
        let sizes = Sizes()
        let host = UIHostingController(rootView: Probe(sizes: sizes) { content })
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        host.view.layoutIfNeeded()
        window.isHidden = true
        return sizes
    }

    private func log(_ line: String) {
        guard let folder = ProcessInfo.processInfo.environment["LOCKCARD_OUT"] else { return }
        try? FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
        let path = folder + "/layout.txt"
        let entry = line + "\n"
        if let handle = FileHandle(forWritingAtPath: path) {
            handle.seekToEndOfFile()
            handle.write(Data(entry.utf8))
            try? handle.close()
        } else {
            try? entry.write(toFile: path, atomically: true, encoding: .utf8)
        }
    }

    private func describe(_ sizes: Sizes) -> String {
        "ideal \(sizes.ideal.width) x \(sizes.ideal.height), wide \(sizes.wide.width) x \(sizes.wide.height), card \(sizes.card.width) x \(sizes.card.height)"
    }

    // A width that can be drawn: a finite number, not wider than a few screens.
    private func assertDrawable(_ sizes: Sizes, _ label: String, limit: CGFloat = 1200, file: StaticString = #filePath, line: UInt = #line) {
        for (name, size) in [("ideal", sizes.ideal), ("wide", sizes.wide), ("card", sizes.card)] {
            XCTAssertTrue(size.width.isFinite, "\(label): \(name) width is \(size.width)", file: file, line: line)
            XCTAssertTrue(size.height.isFinite, "\(label): \(name) height is \(size.height)", file: file, line: line)
            // A card fills the width it is offered (the "wide" look offers 10 000), so only the other two are held to a limit.
            if size.width.isFinite, name != "wide" {
                XCTAssertLessThan(size.width, limit, "\(label): \(name) width is \(size.width)", file: file, line: line)
            }
        }
    }

    private func info(to destination: String) -> RideInfo {
        RideInfo(routeLabel: "20", fillHex: "0075C9", inkHex: "FFFFFF", isRail: false, destination: destination,
                 stopName: "", vehicleId: "6142")
    }

    private func live(_ seconds: Double, stop: String = "16th & California") -> RideActivityState {
        let now = Date()
        return RideActivityState(scheduled: now.addingTimeInterval(seconds - 300), predicted: now.addingTimeInterval(seconds),
                                 reportedAt: now.addingTimeInterval(-5), basis: .live, stopName: stop, role: .picked, stopsAway: 3)
    }

    func testLockScreenCardHasADrawableSize() {
        let long = "Extraordinarily Long Boulevard & Northwest Something Parkway Station"
        let cases: [(String, RideInfo, RideActivityState)] = [
            ("short name, 9 minutes", info(to: "Union Station"), live(590)),
            ("long name, 9 minutes", info(to: long), live(590, stop: long)),
            ("short name, 2 minutes", info(to: "Union Station"), live(130)),
            ("short name, 75 minutes", info(to: "Union Station"), live(75 * 60 + 20)),
            ("under a minute", info(to: "Union Station"), live(40))
        ]
        for (label, info, state) in cases {
            let sizes = measure(RideLockScreenView(info: info, state: state, isStale: false))
            log("lock screen card, \(label): " + describe(sizes))
            assertDrawable(sizes, "lock screen card, \(label)")
        }
    }

    func testBigMinutesHaveADrawableSize() {
        let rider = info(to: "Union Station")
        for seconds in [590.0, 130, 65, 40] {
            let text = RideCardText.make(info: rider, state: live(seconds), isStale: false, now: Date())
            for (label, font) in [("card", Font.title2.weight(.bold)), ("island", Font.title3.weight(.bold))] {
                let sizes = measure(RideBigText(text: text, font: font))
                log("big text \(label), \(Int(seconds)) s: " + describe(sizes))
                assertDrawable(sizes, "big text \(label), \(Int(seconds)) s", limit: 300)
            }
        }
    }

    // Not an assertion: what the system's own timer says at each moment, and how wide a bare live Text says it is. This is
    // the evidence for how the countdown is worded and sized, kept in the check's output.
    func testRecordWhatTheTimerSays() {
        guard #available(iOS 18.0, *) else { return }
        let target = Date().addingTimeInterval(3600)
        for (label, range) in [("from now", Date()..<target), ("from the distant past", Date.distantPast..<target)] {
            let style = SystemFormatStyle.Timer(countingDownIn: range, showsHours: false, maxFieldCount: 1, maxPrecision: .seconds(60))
            for offset in [-3000.0, -650, -125, -119, -90, -61, -59, -30, 0, 30] {
                let moment = target.addingTimeInterval(offset)
                if range.contains(moment) || offset >= 0 {
                    log("timer \(label), \(Int(-offset)) s to go: \"\(String(style.format(moment).characters))\"")
                }
            }
        }
        let range = Date()..<Date().addingTimeInterval(590)
        let bare = Text(.currentDate, format: .timer(countingDownIn: range, showsHours: false, maxFieldCount: 1, maxPrecision: .seconds(60)))
        log("bare ticking Text, 590 s: " + describe(measure(bare)))
        log("bare Text(.timer style): " + describe(measure(Text(Date().addingTimeInterval(590), style: .timer))))
        log("bare Text(timerInterval:): " + describe(measure(Text(timerInterval: Date()...Date().addingTimeInterval(590), showsHours: false))))
    }
}
#endif
