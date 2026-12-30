import SwiftUI

// The Live Activity's screens. The widget extension puts them on the Lock Screen and in the Dynamic Island;
// the app draws the same views in its sample gallery so they can be looked at without a Lock Screen.

extension Color {
    init(rideHex hex: String) {
        let value = Int(hex.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0x808080
        self.init(red: Double((value >> 16) & 255) / 255, green: Double((value >> 8) & 255) / 255,
                  blue: Double(value & 255) / 255)
    }
}

struct RideInfo: Equatable {
    var routeLabel: String
    var fillHex: String
    var inkHex: String
    var isRail: Bool
    var destination: String
    var stopName: String
    var vehicleId: String
}

extension RideInfo {
    // The line under the destination: the stop the vehicle is heading for, or the stop being counted down to.
    static func subtitle(_ info: RideInfo, _ state: RideActivityState) -> String {
        if let next = state.nextStop, !next.isEmpty { return "Next stop: " + next }
        return info.stopName
    }
}

struct RideBadgeSmall: View {
    let info: RideInfo
    var compact = false

    var body: some View {
        Text(info.routeLabel)
            .font((compact ? Font.caption : Font.subheadline).weight(.heavy))
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .foregroundStyle(Color(rideHex: info.inkHex))
            .padding(.horizontal, compact ? 6 : 9)
            .frame(minWidth: compact ? 26 : 38, minHeight: compact ? 22 : 30)
            .background(Color(rideHex: info.fillHex), in: RoundedRectangle(cornerRadius: info.isRail ? 7 : 16))
            .accessibilityLabel("Route \(info.routeLabel)")
    }
}

// The big number: a countdown that ticks by itself while the data is current, and plain words when it is not.
struct RideCountdown: View {
    let display: RideActivityDisplay
    let now: Date
    var size: Font = .title.weight(.bold)

    var body: some View {
        Group {
            if let target = display.target, target > now {
                Text(timerInterval: now...target, pauseTime: nil, countsDown: true, showsHours: false)
                    .monospacedDigit()
                    .font(size)
                    .lineLimit(1)
            } else {
                // Words ("Scheduled 2:10 AM", "Last known 2:02 AM", "Canceled") may take two lines.
                Text(display.headline)
                    .font(.title3.weight(.bold))
                    .lineLimit(2)
                    .minimumScaleFactor(0.7)
            }
        }
        .multilineTextAlignment(.trailing)
        .foregroundStyle(tint(display.tone))
    }

    private func tint(_ tone: RideActivityDisplay.Tone) -> Color {
        switch tone {
        case .normal: return .primary
        case .late: return .orange
        case .early: return .blue
        case .warning: return .orange
        case .muted: return .secondary
        }
    }
}

struct RideLockScreenView: View {
    let info: RideInfo
    let state: RideActivityState
    let isStale: Bool
    var now = Date()

    var body: some View {
        let display = RideActivityDisplay.make(state, isStale: isStale, now: now)
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .center, spacing: 10) {
                RideBadgeSmall(info: info)
                VStack(alignment: .leading, spacing: 1) {
                    Text(info.destination.isEmpty ? "Route \(info.routeLabel)" : info.destination)
                        .font(.headline).lineLimit(1)
                    Text(RideInfo.subtitle(info, state)).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                        .minimumScaleFactor(0.85)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                RideCountdown(display: display, now: now)
                    .frame(maxWidth: 130, alignment: .trailing)
            }
            HStack(spacing: 6) {
                Text(display.status).font(.subheadline.weight(.semibold))
                    .foregroundStyle(display.tone == .late || display.tone == .warning ? Color.orange : Color.primary)
                Text(display.detail).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            if display.current, let reported = state.reportedAt {
                HStack(spacing: 4) {
                    Text("Updated").font(.caption)
                    Text(reported, style: .timer).font(.caption).monospacedDigit()
                    Text("ago").font(.caption)
                }.foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .accessibilityElement(children: .combine)
    }
}

// Pieces of the Dynamic Island, shared by the real island and the gallery.
struct RideIslandCenter: View {
    let info: RideInfo
    let state: RideActivityState
    var body: some View {
        VStack(spacing: 1) {
            Text(info.destination.isEmpty ? "Route \(info.routeLabel)" : info.destination)
                .font(.subheadline.weight(.semibold)).lineLimit(1)
            Text(RideInfo.subtitle(info, state)).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
    }
}

struct RideIslandBottom: View {
    let state: RideActivityState
    let isStale: Bool
    var now = Date()

    var body: some View {
        let display = RideActivityDisplay.make(state, isStale: isStale, now: now)
        HStack(spacing: 6) {
            Text(display.status).font(.footnote.weight(.semibold))
                .foregroundStyle(display.tone == .late || display.tone == .warning ? Color.orange : Color.primary)
            Text(display.detail).font(.caption2).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7)
        }
    }
}

struct RideIslandCompactTrailing: View {
    let state: RideActivityState
    let isStale: Bool
    var now = Date()

    var body: some View {
        let display = RideActivityDisplay.make(state, isStale: isStale, now: now)
        Group {
            if let target = display.target, target > now {
                Text(timerInterval: now...target, pauseTime: nil, countsDown: true, showsHours: false)
                    .monospacedDigit().frame(maxWidth: 52)
            } else if display.current {
                Text("Now")
            } else {
                Image(systemName: "clock.badge.exclamationmark")
            }
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(display.current ? Color.primary : Color.orange)
    }
}
