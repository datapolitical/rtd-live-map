#if DEBUG
import SwiftUI
import ActivityKit

// Starts a real Live Activity from made-up data, so the Lock Screen check (ios/lock-screen.sh) can lock the simulator and
// look at the card the way iOS draws it. The gallery draws the same views inside the app, which can look fine while the
// Lock Screen does not. `-LockCardScenario NAME` opens a plain page that ends any activity left over and starts NAME.
// Nothing here is a real vehicle, stop or rider.
enum LockCardScenario {
    static var requested: String? { UserDefaults.standard.string(forKey: "LockCardScenario") }

    static let longName = "Extraordinarily Long Boulevard & Northwest Something Parkway Station"

    // The names the check knows. Times are relative to `now`. Every report time is in the future, so the card stays
    // current for the whole check, which waits a few minutes between its two looks at the countdown.
    static func make(_ name: String, now: Date = Date()) -> (RideActivityAttributes, RideActivityState)? {
        func at(_ seconds: Double) -> Date { now.addingTimeInterval(seconds) }
        func attributes(_ label: String, to destination: String, rail: Bool = false) -> RideActivityAttributes {
            let paint = Paint(label)
            return RideActivityAttributes(kind: .vehicle, routeLabel: label, fillHex: paint.fill.rideHex, inkHex: paint.ink.rideHex,
                                          isRail: rail, destination: destination, stopName: "", vehicleId: "6142",
                                          tripId: "lockcard-sample", stopSequence: nil, scheduledStart: false, place: nil)
        }
        func live(_ seconds: Double, late: Double = 0, stop: String = "16th & California", away: Int? = 3) -> RideActivityState {
            RideActivityState(scheduled: at(seconds - late * 60), predicted: at(seconds), reportedAt: at(600), basis: .live,
                              stopName: stop, role: .picked, stopsAway: away)
        }
        switch name {
        case "short":
            return (attributes("20", to: "Union Station"), live(590))
        case "long":
            return (attributes("20", to: longName),
                    live(590, stop: RideWords.shorten("Northwest Something Parkway & Extraordinarily Long Boulevard Station",
                                                      limit: RideWords.stopLimit)))
        case "late":
            return (attributes("20", to: "Colfax & Billings"), live(590, late: 5))
        case "train":
            return (attributes("A", to: "Denver Airport", rail: true), live(590, stop: "Union Station", away: 4))
        case "lastknown":
            return (attributes("20", to: "Colfax & Billings"),
                    RideActivityState(scheduled: at(360), predicted: at(420), reportedAt: at(-480), basis: .live,
                                      stopName: "16th & California", role: .picked, stopsAway: 3))
        case "scheduled":
            return (attributes("20", to: "Colfax & Billings"),
                    RideActivityState(scheduled: at(660), predicted: nil, reportedAt: nil, basis: .scheduleOnly,
                                      stopName: "16th & California"))
        default:
            return nil
        }
    }
}

struct LockCardProbe: View {
    let name: String
    @State private var status = "starting"

    var body: some View {
        VStack(spacing: 12) {
            Text("Lock Screen check").font(.title2.bold())
            Text(status).accessibilityIdentifier("lockcard.status")
        }
        .task { status = await Self.start(name) }
    }

    @MainActor
    static func start(_ name: String) async -> String {
        guard let (attributes, state) = LockCardScenario.make(name) else { return "unknown scenario \(name)" }
        for old in Activity<RideActivityAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return "failed: Live Activities are off" }
        do {
            // No stale date: the check wants the card to keep counting down while nothing updates it.
            _ = try Activity.request(attributes: attributes, content: ActivityContent(state: state, staleDate: nil), pushType: nil)
            return "started \(name)"
        } catch {
            return "failed: \(error.localizedDescription)"
        }
    }
}
#endif
