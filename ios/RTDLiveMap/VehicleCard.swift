import SwiftUI

struct RouteBadge: View {
    let route: Route
    var guess = false
    // Less padding, for a list row with a narrow place for the badge (a long label such as FreeRide).
    var compact = false

    var body: some View {
        let paint = Paint(route.colorKey)
        Text(route.label)
            .font(.headline.weight(.heavy))
            .lineLimit(1)
            .minimumScaleFactor(0.55)
            .foregroundStyle(Color(uiColor: paint.ink))
            .padding(.horizontal, compact ? 5 : 10)
            .frame(minWidth: compact ? 36 : 42, minHeight: 36)
            .background(Color(uiColor: paint.fill), in: RoundedRectangle(cornerRadius: route.isRail ? 9 : 20))
            .overlay {
                if guess { RoundedRectangle(cornerRadius: route.isRail ? 9 : 20).stroke(.orange, lineWidth: 3) }
            }
            .accessibilityLabel("\(guess ? "Likely route" : "Route") \(route.label)")
    }
}

// A stop's photo on its way to the sheet.
private struct ShownPhoto: Identifiable {
    let id = UUID()
    let photo: StopPhoto
}

struct VehicleCard: View {
    @ObservedObject var model: LiveModel
    @ObservedObject var site: SiteData
    let item: Vehicle
    let route: Route
    @Binding var expanded: Bool
    let recenter: () -> Void
    let pickStop: (Int) -> Void
    let backToBus: () -> Void
    let openStop: (String) -> Void
    var maxHeight: CGFloat = .infinity     // taller than this and the card scrolls; nothing on it is removed
    @Environment(\.verticalSizeClass) private var heightClass
    @Environment(\.rides) private var rides
    @State private var shown: ShownPhoto?

    private var destination: String {
        if !item.destination.isEmpty { return item.destination }
        return route.name.isEmpty ? (item.line.isEmpty ? "No route reported" : "Route \(route.label)") : route.name
    }

    var body: some View {
        CappedScroll(limit: maxHeight) { content }
            .sheet(item: $shown) { StopPhotoSheet(photo: $0.photo) }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 10) {
                RouteBadge(route: route, guess: item.isGuess)
                VStack(alignment: .leading, spacing: 2) {
                    Text(destination).font(.headline).lineLimit(2)
                    Text((item.isGuess ? "Likely route · " : "") + (route.isRail ? "Train " : "Vehicle ") + item.number)
                        .font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                ConnectionButton(item: item, rail: route.isRail)
                Button(action: recenter) {
                    Image(systemName: "scope").font(.title3).frame(width: 44, height: 44)
                }.accessibilityLabel("Center on vehicle")
                CloseButton { model.select(nil) }
            }
            TimelineView(.periodic(from: .now, by: 1)) { clock in
                let now = clock.date.timeIntervalSince1970
                // "Last known" is about this vehicle's own position, as on the web: two minutes or more
                // since its last report, or no report time at all.
                let last = item.needsCaution(at: now)
                VStack(alignment: .leading, spacing: 7) {
                    let time = item.age(at: now).map { (last ? "Last known " : "Reported ") + elapsed($0) }
                    Text(time ?? "Position time unknown")
                        .monospacedDigit().foregroundStyle(last ? Color.orange : Color.secondary)
                    if !last {
                        let details = [item.delayText, item.crowding].compactMap { $0 }.joined(separator: " · ")
                        if !details.isEmpty { Text(details).fontWeight(.semibold) }
                    }
                    if item.tripToRequest != nil, model.fleet?.current(at: now) == true || model.link == .example {
                        arrivals(at: now)
                    }
                }
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let rides { RideActionsRow(hub: rides, item: item, route: route) }
        }
    }

    private func clockText(_ stop: Arrival) -> String {
        stop.time.map { DenverClock.string($0) } ?? ""
    }

    private func summary(_ stop: Arrival, at now: TimeInterval) -> String {
        guard let time = stop.time else { return "" }
        return stop.predicted ? "\(max(0, Int(ceil((time - now) / 60)))) min" : "Scheduled " + DenverClock.string(time)
    }

    @ViewBuilder private func arrivals(at now: TimeInterval) -> some View {
        switch model.stops {
        case .none: Text("Waiting for the trip feed").foregroundStyle(.secondary)
        case .loading: Text("Getting stops…").foregroundStyle(.secondary)
        case .unavailable: Text("Stop times unavailable").foregroundStyle(.secondary)
        case .ready(let rows):
            let next = rows.upcoming(at: now)
            if let first = next.first {
                let picked = model.state.stop.flatMap { id in next.first { $0.id == id } }
                let lead = picked ?? first
                Divider()
                Button { expanded.toggle() } label: {
                    HStack(alignment: .center, spacing: 10) {
                        VStack(alignment: .leading) {
                            Text(expanded ? "Upcoming stops" : (picked == nil ? "Next · " : "Stop · ") + lead.stop)
                                .lineLimit(2).fontWeight(.semibold)
                            if expanded { Text("Denver time").font(.caption) }
                        }
                        Spacer(minLength: 0)
                        if !expanded { Text(summary(lead, at: now)).fontWeight(.semibold) }
                        Image(systemName: expanded ? "chevron.down" : "chevron.up")
                    }
                    .frame(minHeight: 44)
                }
                // Side by side where they fit (a wide phone gets one line, the smallest two), so the card stays short.
                FlowLayout(spacing: 16, rowSpacing: 0) {
                    if picked != nil {
                        Button(action: backToBus) {
                            Label("Back to bus", systemImage: "bus").fontWeight(.semibold).frame(minHeight: 44)
                        }
                        .accessibilityHint("Show the vehicle on the map again")
                    }
                    // The picked stop's photo, fetched only when it is asked for (the web's "Show me the stop").
                    if let picked, let stopPhoto = site.photos.value?.photo(for: picked.stopId) {
                        Button { shown = ShownPhoto(photo: stopPhoto) } label: {
                            Label("Show me the stop", systemImage: "photo").fontWeight(.semibold).frame(minHeight: 44)
                        }
                        .accessibilityHint("Open a photo of this stop")
                    }
                    // The stop on the list the rider picked: everything that comes there, not just this bus.
                    if let picked, !picked.stopId.isEmpty {
                        Button { openStop(picked.stopId) } label: {
                            Label("All arrivals here", systemImage: "list.bullet").fontWeight(.semibold).frame(minHeight: 44)
                        }
                        .accessibilityHint("Open this stop's card with every bus coming")
                    }
                }
                if expanded {
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(next) { stop in
                                let chosen = stop.id == picked?.id
                                Button { pickStop(stop.id) } label: {
                                    HStack {
                                        Text(stop.stop).fontWeight(chosen ? .semibold : .regular)
                                        Spacer()
                                        VStack(alignment: .trailing) {
                                            Text(clockText(stop)).monospacedDigit().fontWeight(.semibold)
                                            Text(stop.predicted ? "Predicted" : "Scheduled")
                                                .font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                    .padding(.vertical, 6).padding(.horizontal, 6)
                                    .frame(minHeight: 44)
                                    .background(chosen ? Color.accentColor.opacity(0.15) : Color.clear,
                                                in: RoundedRectangle(cornerRadius: 8))
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityElement(children: .combine)
                                .accessibilityHint(chosen ? "Show the vehicle again" : "Show this stop on the map")
                                .accessibilityAddTraits(chosen ? .isSelected : [])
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

// A column as tall as its content up to a limit, and a scroll view past it. Used where a panel that is too tall would
// squeeze the map to nothing on the smallest phones.
struct CappedScroll<Content: View>: View {
    let limit: CGFloat
    let content: Content
    @State private var natural: CGFloat = 0

    init(limit: CGFloat, @ViewBuilder content: () -> Content) {
        self.limit = limit
        self.content = content()
    }

    private static var contentId: String { "capped-scroll-content" }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                content
                    .background(GeometryReader { Color.clear.preference(key: NaturalHeightKey.self, value: $0.size.height) })
                    .id(Self.contentId)
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: natural > 0 ? min(natural, limit) : min(limit, 320))
            .onPreferenceChange(NaturalHeightKey.self) { natural = $0 }
            #if DEBUG
            // The sample pictures at the largest text size (`-SampleScrollToEnd`) show the foot of the panel, where its buttons are.
            .task {
                guard CommandLine.arguments.contains("-SampleScrollToEnd") else { return }
                try? await Task.sleep(nanoseconds: 4_000_000_000)
                proxy.scrollTo(Self.contentId, anchor: .bottom)
            }
            #endif
        }
    }
}

private struct NaturalHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}
