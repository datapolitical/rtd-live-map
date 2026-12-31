import SwiftUI

// Union Station, Civic Center and Decatur-Federal along the top of the map: how many vehicles are there and on
// which routes, the whole list on a tap, and where the rider is at Union or Civic, what leaves next by route and
// destination. public/map.js renderHubStrip, departures.mjs.

@MainActor private func routeFor(_ id: String, _ live: LiveModel) -> Route {
    live.fleet?.routes[id] ?? Route(label: id.isEmpty ? "?" : id, name: "", isRail: false, colorKey: id)
}

struct StationStrip: View {
    @ObservedObject var browse: BrowseModel
    @ObservedObject var live: LiveModel

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let sections = browse.stripSections(fleet: live.fleet)
            VStack(alignment: .leading, spacing: 6) {
                ForEach(StripLine.lines(sections)) { line in
                    if line.sections.count > 1 {
                        FlowLayout(spacing: 6) {
                            ForEach(line.sections) { section in
                                HubBox(browse: browse, live: live, section: section)
                            }
                        }
                    } else if let section = line.sections.first {
                        HubBox(browse: browse, live: live, section: section)
                    }
                }
            }
            .frame(maxWidth: 520, alignment: .leading)
        }
    }
}

private struct HubBox: View {
    @ObservedObject var browse: BrowseModel
    @ObservedObject var live: LiveModel
    let section: StripSection
    @State private var gridHeight: CGFloat = 0

    private var hub: Hub { section.hub }
    private var count: Int { section.vehicles.count }

    var body: some View {
        Group {
            if section.folded { slim }
            else if let view = section.departures { departures(view) }
            else { vehicles }
        }
        .simultaneousGesture(TapGesture().onEnded { browse.touchBoxes() })
    }

    // A thin line with the station's name: what is left of a box when it folds.
    private var slim: some View {
        Button {
            if section.foldedByOther { browse.tapHub(hub.id) } else { browse.unfoldBox(hub.id) }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "chevron.down").font(.caption2.bold())
                Text(section.departures == nil ? "\(hub.name) · \(count)" : "\(hub.name) · leaving next")
                    .font(.footnote.weight(.semibold))
            }
            .padding(.horizontal, 12).frame(minHeight: 32)
            .background(.regularMaterial, in: Capsule())
            .overlay(Capsule().stroke(Color(uiColor: MapInk.hub), lineWidth: 1.5))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(hub.name), \(count) vehicles. Double tap to open")
    }

    // The station's vehicles: a count and the first few routes, the whole list on a tap.
    private var vehicles: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { browse.tapHub(hub.id) } label: {
                HStack(spacing: 8) {
                    Text(hub.name).font(.subheadline.weight(.bold))
                    Text(section.open ? "\(count) here now" : "\(count) vehicles")
                        .font(.subheadline).foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    if !section.open { routesPreview }
                    Image(systemName: section.open ? "chevron.up" : "chevron.down").font(.caption.bold())
                }
                .frame(minHeight: 40)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(hub.name), \(count) vehicles")
            .accessibilityHint(section.open ? "Fold the vehicles back" : "Show every vehicle here")
            if section.open {
                // Only as tall as the badges need (measured, then capped); a long list scrolls.
                ScrollView {
                    vehicleGrid
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(GeometryReader { Color.clear.preference(key: GridHeightKey.self, value: $0.size.height) })
                }
                .onPreferenceChange(GridHeightKey.self) { gridHeight = $0 }
                .frame(height: min(max(gridHeight, 44), 150))
                .scrollBounceBehavior(.basedOnSize)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 4)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color(uiColor: MapInk.hub), lineWidth: 1.5))
    }

    private var vehicleGrid: some View {
        FlowLayout(spacing: 6) {
            ForEach(section.vehicles) { vehicle in
                Button {
                    browse.pickVehicle(vehicle.id)
                    browse.command = MapCommand(.street, [vehicle.coordinate])
                } label: {
                    RouteBadge(route: routeFor(vehicle.line, live), guess: vehicle.isGuess)
                        .scaleEffect(0.9)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(vehicle.line.isEmpty ? "No route" : "Route \(routeFor(vehicle.line, live).label)"), vehicle \(vehicle.number)")
            }
        }
    }

    private var routesPreview: some View {
        let routes = Array(NSOrderedSet(array: section.vehicles.map(\.line).filter { !$0.isEmpty })) as? [String] ?? []
        return HStack(spacing: 4) {
            ForEach(routes.prefix(4), id: \.self) { id in
                Text(routeFor(id, live).label)
                    .font(.caption.weight(.heavy))
                    .lineLimit(1).fixedSize()
                    .padding(.horizontal, 6).frame(minWidth: 26, minHeight: 22)
                    .foregroundStyle(Color(uiColor: Paint(routeFor(id, live).colorKey).ink))
                    .background(Color(uiColor: Paint(routeFor(id, live).colorKey).fill), in: Capsule())
            }
            if routes.count > 4 { Text("+\(routes.count - 4)").font(.caption.weight(.semibold)).foregroundStyle(.secondary) }
        }
    }

    // What leaves next, by route and destination, with the gate: the box's own list while the rider is here.
    private func departures(_ view: DeparturesView) -> some View {
        let all = view.groups
        let rest = StationTrips.resting(all)
        let shown = section.open ? all : rest.shown
        return VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text("\(hub.name) · leaving next").font(.subheadline.weight(.bold))
                Spacer(minLength: 0)
                Button { browse.foldBox(hub.id) } label: {
                    Image(systemName: "chevron.up").font(.caption.bold()).frame(width: 36, height: 36)
                }
                .accessibilityLabel("Fold \(hub.name)")
            }
            if shown.isEmpty {
                Text("Nothing leaves in the next two hours.").font(.subheadline).foregroundStyle(.secondary).padding(.bottom, 6)
            }
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(shown, id: \.key) { group in
                        Button { browse.pickDeparture(hub: hub.id, key: group.key) } label: {
                            DepartureLine(group: group, route: routeFor(group.route, live))
                        }
                        .buttonStyle(.plain)
                        .accessibilityHint("Show these buses on the map")
                    }
                    if !section.open, rest.more > 0 {
                        Button { browse.tapHub(hub.id) } label: {
                            Text("\(rest.more) more lines").font(.footnote.weight(.semibold)).frame(minHeight: 36)
                        }
                    }
                }
            }
            .frame(maxHeight: section.open ? 260 : 200)
        }
        .padding(.horizontal, 12).padding(.vertical, 4)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color(uiColor: MapInk.hub), lineWidth: 1.5))
    }
}

// One line of a station's list: the route, where it goes, its gate, the next times.
struct DepartureLine: View {
    let group: DepartureGroup
    let route: Route
    var limit = 3

    var body: some View {
        HStack(spacing: 10) {
            RouteBadge(route: route, compact: true).scaleEffect(0.85).frame(width: 60)
            VStack(alignment: .leading, spacing: 1) {
                Text(group.head).font(.subheadline.weight(.semibold)).lineLimit(1)
                if !group.gate.isEmpty { Text(group.gate).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 4)
            ForEach(Array(group.deps.prefix(limit).enumerated()), id: \.offset) { _, dep in
                Text(Rider.minutes(dep.seconds))
                    .font(.subheadline.weight(.bold)).monospacedDigit()
                    .foregroundStyle(dep.live ? Color(uiColor: MapInk.goldText) : Color.secondary)
            }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}

// A line picked in a station's list: its times, and on the map only its own buses carry minutes.
struct DepartureCard: View {
    @ObservedObject var browse: BrowseModel
    @ObservedObject var live: LiveModel

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            if let picked = browse.pickedGroup(fleet: live.fleet) {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(picked.hub.name).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        DepartureLine(group: picked.group, route: routeFor(picked.group.route, live), limit: 5)
                        Text("Buses of this line on the map show their minutes.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    CloseButton { browse.clearDeparturePick() }
                }
            }
        }
    }
}

private struct GridHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

// Left to right, onto a new line when the next one does not fit. Unlike a lazy grid it reports the height it needs, so a
// box around a short list is only as tall as its rows. One that is wider than the whole row (a long label at a large text
// size) is given the row's width instead of its own, so its text wraps and the layout is never wider than it was offered.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6
    var rowSpacing: CGFloat?        // between lines; the same as spacing when not given

    private struct Placed {
        var origin: CGPoint
        var proposal: ProposedViewSize
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        place(subviews, width: proposal.width ?? .infinity).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let placed = place(subviews, width: bounds.width).placed
        for (index, item) in placed.enumerated() {
            subviews[index].place(at: CGPoint(x: bounds.minX + item.origin.x, y: bounds.minY + item.origin.y), proposal: item.proposal)
        }
    }

    private func place(_ subviews: Subviews, width: CGFloat) -> (placed: [Placed], size: CGSize) {
        var placed: [Placed] = []
        var x: CGFloat = 0, y: CGFloat = 0, rowHeight: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            var proposal = ProposedViewSize.unspecified
            var size = view.sizeThatFits(proposal)
            if width.isFinite, size.width > width {
                proposal = ProposedViewSize(width: width, height: nil)
                size = view.sizeThatFits(proposal)
            }
            if x > 0, x + size.width > width {
                x = 0
                y += rowHeight + (rowSpacing ?? spacing)
                rowHeight = 0
            }
            placed.append(Placed(origin: CGPoint(x: x, y: y), proposal: proposal))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
            widest = max(widest, x - spacing)
        }
        return (placed, CGSize(width: widest, height: y + rowHeight))
    }
}
