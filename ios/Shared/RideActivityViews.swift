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
//
// The card's width must never come from the ticking text. iOS measures a Live Activity in another process, where a Text
// that ticks by itself has no width that can be laid out, and a row that is fixed to the width of its contents (fixedSize)
// turns that into a size that is not a number: the whole card is then drawn blank. So the ticking text is laid over plain
// text that sets the width ("88 min": wider than any count a ride shows), and the ticking text takes whatever size it is
// given.
struct RideBigText: View {
    let text: RideCardText
    var font: Font = .title2.weight(.bold)

    var body: some View {
        Group {
            if #available(iOS 18.0, *), let target = text.bigDate {
                RideTickingMinutes(target: target)
            } else {
                Text(text.big).fixedSize(horizontal: true, vertical: false)
            }
        }
        .font(font)
        .lineLimit(1)
        .foregroundStyle(RideTint.color(text.tone))
    }
}

// Whole minutes left until `target`, counting down on their own.
//
// The range the timer counts down in starts at Date.distantPast, never at the moment the view is drawn. A range that
// starts "now" is a new range each time iOS draws the card again (a locked iPhone wakes, an update arrives), and the
// system has to work out how far along it is; a range that never moves has one answer at any moment: the time left until
// `target`, rounded down. ios/lock-screen.sh turns the screen off for 45 and 150 seconds at a time, wakes it and compares
// the minutes in the picture with the clock; this is the form it checks.
//
// The short words ("9 min") come from .sizeDependent, which gives the short form when the box is as narrow as the short
// form needs: the plain text under the live text is as wide as "88 min", and no wider.
@available(iOS 18.0, *)
struct RideTickingMinutes: View {
    let target: Date

    static func style(to target: Date) -> SystemFormatStyle.Timer {
        SystemFormatStyle.Timer(countingDownIn: Swift.min(Date.distantPast, target)..<target, showsHours: false, maxFieldCount: 1,
                                maxPrecision: .seconds(60))
    }

    var body: some View {
        Text("88 min")
            .fixedSize(horizontal: true, vertical: false)
            .hidden()
            .accessibilityHidden(true)
            .overlay(alignment: .trailing) {
                Text(.currentDate, format: Self.style(to: target))
                    .textVariant(.sizeDependent)
                    .multilineTextAlignment(.trailing)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }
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
            RideBigText(text: text, font: .title3.weight(.bold))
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
