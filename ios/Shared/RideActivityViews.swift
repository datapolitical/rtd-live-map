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

// The big number: whole minutes in words ("8 min", "now"), never m:ss. From iOS 18 the system keeps the minutes ticking
// down by itself between updates (SystemFormatStyle.Timer at minute precision); before that the app pushes an update each
// time the minute changes. Words ("Scheduled", "Last known", "Canceled", "Arrived") are plain text.
struct RideBigText: View {
    let text: RideCardText
    var font: Font = .title2.weight(.bold)
    var limit: CGFloat = 130

    var body: some View {
        Group {
            if #available(iOS 18.0, *), let target = text.bigDate {
                Text(.currentDate, format: .timer(countingDownIn: Swift.min(Date(), target)..<target, showsHours: false, maxFieldCount: 1,
                                                  maxPrecision: .seconds(60)))
            } else {
                Text(text.big)
            }
        }
        .font(font)
        .lineLimit(1)
        .foregroundStyle(RideTint.color(text.tone))
        // Its own width and no more: a frame with a maximum width would claim that much and squeeze the names beside it.
        .fixedSize(horizontal: true, vertical: false)
    }
}

enum RideTint {
    static func color(_ tone: RideActivityDisplay.Tone) -> Color {
        switch tone {
        case .normal: return .primary
        case .late: return .orange
        case .early: return .blue
        case .warning: return .orange
        case .muted: return .secondary
        }
    }

    static func status(_ tone: RideActivityDisplay.Tone) -> Color {
        tone == .late || tone == .warning ? .orange : (tone == .early ? .blue : .secondary)
    }
}

// The Lock Screen card. Every line is one line; a long name shortens at the end and shrinks a little first.
struct RideLockScreenView: View {
    let info: RideInfo
    let state: RideActivityState
    let isStale: Bool
    var now = Date()

    var body: some View {
        let text = RideCardText.make(info: info, state: state, isStale: isStale, now: now)
        HStack(alignment: .top, spacing: 10) {
            RideBadgeSmall(info: info)
            VStack(alignment: .leading, spacing: 3) {
                Text(text.title).font(.headline).lineLimit(1).minimumScaleFactor(0.8)
                Text(text.stopLine).font(.subheadline).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.85)
                if !text.status.isEmpty {
                    Text(text.status).font(.footnote.weight(.semibold)).foregroundStyle(RideTint.status(text.tone))
                        .lineLimit(1).minimumScaleFactor(0.8)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: .trailing, spacing: 2) {
                RideBigText(text: text)
                if !text.small.isEmpty {
                    Text(text.small).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .layoutPriority(1)
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .accessibilityElement(children: .combine)
    }
}

// Pieces of the Dynamic Island, shared by the real island and the gallery.
struct RideIslandCenter: View {
    let text: RideCardText
    var body: some View {
        VStack(spacing: 1) {
            Text(text.title).font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.85)
            Text(text.stopLine).font(.caption).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.85)
        }
    }
}

struct RideIslandBottom: View {
    let text: RideCardText
    var body: some View {
        if !text.status.isEmpty {
            Text(text.status).font(.footnote.weight(.semibold)).foregroundStyle(RideTint.status(text.tone))
                .lineLimit(1).minimumScaleFactor(0.8)
        }
    }
}

struct RideIslandTrailing: View {
    let text: RideCardText
    var body: some View {
        VStack(alignment: .trailing, spacing: 1) {
            RideBigText(text: text, font: .title3.weight(.bold), limit: 110)
            if !text.small.isEmpty { Text(text.small).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
        }
    }
}

struct RideIslandCompactTrailing: View {
    let text: RideCardText

    var body: some View {
        Group {
            if let icon = text.compactIcon {
                Image(systemName: icon)
            } else {
                Text(text.compact).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: 52)
            }
        }
        .font(.caption.weight(.semibold))
        .foregroundStyle(text.current ? Color.primary : Color.orange)
    }
}
