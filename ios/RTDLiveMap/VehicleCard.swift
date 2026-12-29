import SwiftUI

struct RouteBadge: View {
    let route: Route
    var guess = false

    var body: some View {
        let paint = Paint(route.colorKey)
        Text(route.label)
            .font(.headline.weight(.heavy))
            .lineLimit(1)
            .foregroundStyle(Color(uiColor: paint.ink))
            .padding(.horizontal, 10)
            .frame(minWidth: 42, minHeight: 36)
            .background(Color(uiColor: paint.fill), in: RoundedRectangle(cornerRadius: route.isRail ? 9 : 20))
            .overlay {
                if guess { RoundedRectangle(cornerRadius: route.isRail ? 9 : 20).stroke(.orange, lineWidth: 3) }
            }
            .accessibilityLabel("\(guess ? "Likely route" : "Route") \(route.label)")
    }
}

struct VehicleCard: View {
    @ObservedObject var model: LiveModel
    let item: Vehicle
    let route: Route
    @Binding var expanded: Bool
    let recenter: () -> Void
    @Environment(\.verticalSizeClass) private var heightClass

    private static let denver: DateFormatter = {
        let clock = DateFormatter()
        clock.locale = Locale(identifier: "en_US")
        clock.timeZone = TimeZone(identifier: "America/Denver")
        clock.dateFormat = "h:mm a"
        return clock
    }()

    private var destination: String {
        if !item.destination.isEmpty { return item.destination }
        return route.name.isEmpty ? (item.line.isEmpty ? "No route reported" : "Route \(route.label)") : route.name
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                RouteBadge(route: route, guess: item.isGuess)
                VStack(alignment: .leading, spacing: 2) {
                    Text(destination).font(.headline).lineLimit(2)
                    Text((item.isGuess ? "Likely route · " : "") + (route.isRail ? "Train " : "Vehicle ") + item.id)
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                Button(action: recenter) {
                    Image(systemName: "scope").font(.title3).frame(width: 44, height: 44)
                }.accessibilityLabel("Center on vehicle")
                CloseButton { model.select(nil) }
            }
            TimelineView(.periodic(from: .now, by: 1)) { clock in
                let now = clock.date.timeIntervalSince1970
                let last = !model.confirmed || item.needsCaution(at: now)
                VStack(alignment: .leading, spacing: 7) {
                    let time = item.age(at: now).map { (last ? "Last known " : "Reported ") + elapsed($0) }
                    Text(time ?? "Position time unknown")
                        .monospacedDigit().foregroundStyle(last ? Color.orange : Color.secondary)
                    if !last {
                        let details = [item.delayText, item.crowding].compactMap { $0 }.joined(separator: " · ")
                        if !details.isEmpty { Text(details).fontWeight(.semibold) }
                    }
                    if item.tripToRequest != nil, model.confirmed, model.fleet?.current(at: now) == true || model.link == .example {
                        arrivals(at: now)
                    }
                }
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    @ViewBuilder private func arrivals(at now: TimeInterval) -> some View {
        switch model.stops {
        case .none: Text("Waiting for the trip feed").foregroundStyle(.secondary)
        case .loading: Text("Getting stops…").foregroundStyle(.secondary)
        case .unavailable: Text("Stop times unavailable").foregroundStyle(.secondary)
        case .ready(let rows):
            let next = rows.filter { $0.time >= now }
            if let first = next.first {
                Divider()
                Button { expanded.toggle() } label: {
                    HStack(alignment: .center, spacing: 10) {
                        VStack(alignment: .leading) {
                            Text(expanded ? "Upcoming stops" : "Next · \(first.stop)")
                                .lineLimit(2).fontWeight(.semibold)
                            if expanded { Text("Denver time").font(.caption) }
                        }
                        Spacer(minLength: 0)
                        if !expanded {
                            Text(first.predicted ? "\(Int(ceil((first.time - now) / 60))) min" : "Scheduled " + Self.denver.string(from: Date(timeIntervalSince1970: first.time)))
                                .fontWeight(.semibold)
                        }
                        Image(systemName: expanded ? "chevron.down" : "chevron.up")
                    }
                    .frame(minHeight: 44)
                }
                if expanded {
                    ScrollView {
                        LazyVStack(spacing: 12) {
                            ForEach(next) { stop in
                                HStack {
                                    Text(stop.stop)
                                    Spacer()
                                    VStack(alignment: .trailing) {
                                        Text(Self.denver.string(from: Date(timeIntervalSince1970: stop.time)))
                                            .monospacedDigit().fontWeight(.semibold)
                                        Text(stop.predicted ? "Predicted" : "Scheduled")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                }.accessibilityElement(children: .combine)
                            }
                        }
                    }.frame(height: heightClass == .compact ? 85 : 165)
                }
            } else {
                Text("No upcoming stops reported").foregroundStyle(.secondary)
            }
        }
    }
}
