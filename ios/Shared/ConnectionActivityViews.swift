import SwiftUI
#if canImport(ActivityKit)
import ActivityKit

// The fixed part of the Live Activity the rider gets when they pick the two buses of "Will I make my connection?". What
// changes over time is ConnectionActivityState. The two together stay under four kilobytes.
struct ConnectionActivityAttributes: ActivityAttributes {
    typealias ContentState = ConnectionActivityState

    var info: ConnectionInfo

    var link: URL? { ConnectionLink.url(mine: info.mineTrip, theirs: info.theirsTrip) }
}
#endif

// The Lock Screen card and the Dynamic Island for the pair. No text here counts down by itself: every word is a plain
// text, drawn again when the app sends a new state or when the system marks the card old. Nothing has a fixed width
// that could be asked for without limit.

extension ConnectionTone {
    private static func dynamic(dark: UIColor, light: UIColor) -> Color {
        Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? dark : light })
    }

    // The same three colours in both appearances, for the card in the app and the one on the Lock Screen.
    var tint: Color {
        switch self {
        case .good: return Self.dynamic(dark: UIColor(red: 0.247, green: 0.698, blue: 0.498, alpha: 1),
                                        light: UIColor(red: 0.07, green: 0.45, blue: 0.27, alpha: 1))
        case .close: return Self.dynamic(dark: UIColor(red: 1.0, green: 0.831, blue: 0.231, alpha: 1),
                                         light: UIColor(red: 0.54, green: 0.35, blue: 0.0, alpha: 1))
        case .bad: return Self.dynamic(dark: UIColor(red: 1.0, green: 0.42, blue: 0.42, alpha: 1),
                                       light: UIColor(red: 0.75, green: 0.15, blue: 0.18, alpha: 1))
        case .plain: return Color.primary
        }
    }
}

struct ConnectionBadge: View {
    let route: String
    let fill: String
    let ink: String
    let rail: Bool
    var compact = false

    var body: some View {
        Text(route)
            .font((compact ? Font.caption : Font.subheadline).weight(.heavy))
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .foregroundStyle(Color(rideHex: ink))
            .padding(.horizontal, compact ? 6 : 9)
            .frame(minWidth: compact ? 26 : 38, minHeight: compact ? 22 : 30)
            .background(Color(rideHex: fill), in: RoundedRectangle(cornerRadius: rail ? 7 : 16))
            .accessibilityLabel("Route \(route)")
    }
}

// One bus: its badge, what it does, and when.
struct ConnectionLegRow: View {
    let leg: ConnectionCardText.Leg

    var body: some View {
        HStack(spacing: 8) {
            ConnectionBadge(route: leg.route, fill: leg.fill, ink: leg.ink, rail: leg.rail, compact: true)
            Text(leg.what).font(.subheadline).foregroundStyle(.primary).lineLimit(1).minimumScaleFactor(0.8)
            Spacer(minLength: 4)
            Text(leg.time).font(.subheadline.weight(.semibold)).monospacedDigit().lineLimit(1).layoutPriority(1)
        }
    }
}

// The Lock Screen card: the answer and the time to spare first, large; then one line for each bus.
struct ConnectionLockScreenView: View {
    let info: ConnectionInfo
    let state: ConnectionActivityState
    let isStale: Bool
    var now = Date()

    var body: some View {
        let text = ConnectionCardText.make(info: info, state: state, isStale: isStale, now: now)
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(text.word).font(.title2.weight(.heavy)).foregroundStyle(text.tone.tint)
                    .lineLimit(2).minimumScaleFactor(0.8)
                if !text.sub.isEmpty {
                    Text(text.sub).font(.title3.weight(.semibold)).foregroundStyle(text.current ? Color.primary : Color.secondary)
                        .lineLimit(1).minimumScaleFactor(0.8)
                }
            }
            if !text.legs.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(text.legs.enumerated()), id: \.offset) { _, leg in ConnectionLegRow(leg: leg) }
                }
                .opacity(text.current ? 1 : 0.75)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16).padding(.vertical, 14)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text.spoken)
    }
}

// Pieces of the Dynamic Island, shared by the real island and the gallery.
struct ConnectionIslandCenter: View {
    let text: ConnectionCardText

    var body: some View {
        VStack(spacing: 1) {
            Text(text.word).font(.headline.weight(.heavy)).foregroundStyle(text.tone.tint).lineLimit(1).minimumScaleFactor(0.7)
            if !text.sub.isEmpty {
                Text(text.sub).font(.subheadline).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
            }
        }
    }
}

struct ConnectionIslandLegs: View {
    let text: ConnectionCardText

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(text.legs.enumerated()), id: \.offset) { _, leg in ConnectionLegRow(leg: leg) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// The island's narrow slot: the minutes to spare, or a mark for the other states.
struct ConnectionCompactTrailing: View {
    let text: ConnectionCardText

    var body: some View {
        Group {
            if let icon = text.compactIcon {
                Image(systemName: icon)
            } else {
                Text(text.compact).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
            }
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(text.current ? text.tone.tint : Color.orange)
    }
}
