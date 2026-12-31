#if DEBUG
import SwiftUI

// The Lock Screen card and Dynamic Island of "Will I make my connection?", with made-up buses, in three pages (one
// screenshot each, light and dark, like the followed vehicle's gallery): 1 plenty of time, in doubt, not updated, left;
// 2 the other states; 3 the Dynamic Island. Shown with `-SampleScreen connectionlock|connectionlock2|connectionisland`.
struct ConnectionActivityGallery: View {
    let page: Int

    private func info(mine: String = "15", theirs: String = "24", stop: String = "Colfax & York", gate: String = "",
                      rail: Bool = false) -> ConnectionInfo {
        let first = Paint(mine)
        let second = Paint(theirs)
        return ConnectionInfo(mineTrip: "100", theirsTrip: "200", mineRoute: mine, mineFill: first.fill.rideHex, mineInk: first.ink.rideHex,
                              mineRail: rail, theirsRoute: theirs, theirsFill: second.fill.rideHex, theirsInk: second.ink.rideHex,
                              theirsRail: false, stopName: stop, gate: gate, walk: 120)
    }

    private func at(_ minutes: Double) -> Double { Date().addingTimeInterval(minutes * 60).timeIntervalSince1970 }

    private func state(_ kind: ConnectionNow.State, who: ConnectionNow.Who? = nil, arrive: Double, leave: Double, reported: Double = -10,
                       notUpdated: Bool = false) -> ConnectionActivityState {
        ConnectionActivityState(state: kind, who: who, arrive: at(arrive), leave: at(leave),
                                reportedAt: Date().addingTimeInterval(reported), notUpdated: notUpdated)
    }

    private var plenty: ConnectionActivityState { state(.coming, arrive: 4, leave: 12) }
    private var doubt: ConnectionActivityState { state(.coming, arrive: 4, leave: 6.5) }
    private var stale: ConnectionActivityState { state(.coming, arrive: 1, leave: 9, reported: -5 * 60) }
    private var left: ConnectionActivityState { state(.left, arrive: 2, leave: -1) }

    private func lock(_ title: String, _ info: ConnectionInfo, _ state: ConnectionActivityState, isStale: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            ConnectionLockScreenView(info: info, state: state, isStale: isStale)
                .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 22))
        }
    }

    private func island(_ title: String, _ info: ConnectionInfo, _ state: ConnectionActivityState, isStale: Bool = false) -> some View {
        let text = ConnectionCardText.make(info: info, state: state, isStale: isStale, now: Date())
        return VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            VStack(spacing: 8) {
                HStack(spacing: 12) {
                    HStack {
                        ConnectionBadge(route: info.theirsRoute, fill: info.theirsFill, ink: info.theirsInk, rail: info.theirsRail, compact: true)
                        Spacer(minLength: 40)
                        ConnectionCompactTrailing(text: text)
                    }
                    .padding(.horizontal, 12).frame(width: 220, height: 38)
                    .background(Color.black, in: Capsule())
                    ConnectionBadge(route: info.theirsRoute, fill: info.theirsFill, ink: info.theirsInk, rail: info.theirsRail, compact: true)
                        .frame(width: 38, height: 38).background(Color.black, in: Circle())
                }
                VStack(spacing: 6) {
                    ConnectionIslandCenter(text: text)
                    ConnectionIslandLegs(text: text)
                }
                .padding(16).frame(maxWidth: .infinity)
                .background(Color.black, in: RoundedRectangle(cornerRadius: 36))
            }
            .environment(\.colorScheme, .dark)
        }
    }

    @ViewBuilder private var content: some View {
        switch page {
        case 1:
            Text("Following a connection (sample)").font(.title3.bold())
            lock("Plenty of time", info(), plenty)
            lock("In doubt", info(), doubt)
            lock("Not updated (the last answer is old)", info(), stale)
            lock("The other bus has left", info(), left)
        case 2:
            Text("Other states (sample)").font(.title3.bold())
            lock("Probably miss", info(), state(.coming, arrive: 4, leave: 5))
            lock("You are there", info(gate: "Gate C"), state(.there, arrive: -1, leave: 6))
            lock("Ended by the app: nothing will update it", info(), state(.coming, arrive: 4, leave: 12, reported: -30, notUpdated: true))
            lock("Your train has no time", info(mine: "A", stop: "Union Station", rail: true), state(.unknown, who: .mine, arrive: 4, leave: 12))
            lock("Marked old by the system", info(), plenty, isStale: true)
        default:
            Text("Dynamic Island (sample)").font(.title3.bold())
            island("Plenty of time", info(), plenty)
            island("In doubt", info(), doubt)
            island("Not updated", info(), stale)
            island("The other bus has left", info(), left)
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) { content }.padding()
        }
    }
}
#endif
