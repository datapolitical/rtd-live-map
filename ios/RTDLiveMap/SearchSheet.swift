import SwiftUI

// The search: routes, buses by fleet number and stops, in the order the website lists them (find-ui.mjs). Saved
// stops are listed while nothing is typed.

struct FindSheet: View {
    @ObservedObject var browse: BrowseModel
    @ObservedObject var live: LiveModel
    @ObservedObject var site: SiteData
    @Environment(\.dismiss) private var dismiss
    @State private var query: String
    private let initial: String

    init(browse: BrowseModel, initial: String = "") {
        self.browse = browse
        self.initial = initial
        live = browse.live
        site = browse.site
        _query = State(initialValue: initial)
    }

    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        NavigationStack {
            List {
                if term.isEmpty {
                    savedSection
                } else {
                    resultsSection
                }
            }
            .listStyle(.plain)
            .navigationTitle("Find")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: "Route, stop or bus number")
            .onSubmit(of: .search) {
                if let row = Find.firstPickable(browse.findRows(term)) { choose(row) }
            }
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
        }
        .onAppear {
            browse.searchOpen = true
            site.needStops()
        }
        .onDisappear { browse.searchOpen = false }
        .onChange(of: query) { _, _ in site.needStops() }
        .task {
            // The search field can empty itself while it is being set up; the text this sheet was opened with (the
            // sample screenshots) is put back if that happened.
            guard !initial.isEmpty else { return }
            for _ in 0..<3 {
                do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
                if query.isEmpty { query = initial }
            }
        }
    }

    // MARK: Typed

    @ViewBuilder private var resultsSection: some View {
        let rows = browse.findRows(term)
        ForEach(rows, id: \.key) { row in
            Button { choose(row) } label: { line(row) }
                .buttonStyle(.plain)
                .disabled(!pickable(row))
        }
        if rows.isEmpty {
            if live.fleet == nil {
                Text("Waiting for vehicles").foregroundStyle(.secondary)
            } else if site.stops.isLoading || (site.stops.needsLoad && !site.stops.failed) {
                Text("Looking up stops…").foregroundStyle(.secondary)
            } else {
                Text("No route, stop or bus matches").foregroundStyle(.secondary)
            }
        }
        if site.stops.failed {
            Text("Stops could not be loaded right now, so only routes and buses are listed.")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func pickable(_ row: FindRow) -> Bool {
        if case .route(let route) = row { return route.pickable }
        return true
    }

    private func choose(_ row: FindRow) {
        switch row {
        case .route(let route):
            guard route.pickable else { return }
            browse.pickRoute(route.id)
        case .bus(let bus):
            browse.pickVehicle(bus.vehicleId)
            if let vehicle = live.fleet?.vehicles[bus.vehicleId] {
                browse.command = MapCommand(.street, [vehicle.coordinate])
            }
        case .stop(let stop):
            browse.openStop(stop.place)
        }
        dismiss()
    }

    @ViewBuilder private func line(_ row: FindRow) -> some View {
        switch row {
        case .route(let route):
            HStack(spacing: 10) {
                RouteBadge(route: live.fleet?.route(route.id) ?? Route(label: route.label, name: "", isRail: false, colorKey: route.id))
                Text(route.longName.isEmpty ? "Route \(route.label)" : route.longName)
                    .foregroundStyle(route.pickable ? Color.primary : Color.secondary).lineLimit(2)
                Spacer(minLength: 6)
                Text(browse.outText(route.count)).font(.subheadline).foregroundStyle(.secondary)
            }
            .frame(minHeight: 44)
        case .bus(let bus):
            HStack(spacing: 10) {
                Image(systemName: bus.kind == "Train" ? "tram.fill" : "bus.fill").foregroundStyle(.tint).frame(width: 42)
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(bus.kind) \(bus.number)").font(.headline)
                    Text(busDetail(bus)).font(.subheadline).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
        case .stop(let stop):
            HStack(spacing: 10) {
                Image(systemName: "mappin.circle.fill").foregroundStyle(.tint).frame(width: 42)
                VStack(alignment: .leading, spacing: 2) {
                    Text(stop.place.name).font(.headline).lineLimit(2)
                    let sub = stop.place.subText(routes: 4)
                    if !sub.isEmpty { Text(sub).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
                }
                Spacer(minLength: 0)
                if browse.saved.has(stop.place) { Image(systemName: "star.fill").foregroundStyle(.yellow) }
            }
            .frame(minHeight: 44)
        }
    }

    private func busDetail(_ bus: BusRow) -> String {
        var parts: [String] = []
        if bus.parked { parts.append("at a garage") }
        if bus.routeId.isEmpty {
            parts.append("no route")
        } else {
            parts.append((bus.guessed ? "likely route " : "route ") + (live.fleet?.route(bus.routeId).label ?? bus.routeId))
        }
        return parts.joined(separator: " · ")
    }

    // MARK: Nothing typed: the saved stops

    @ViewBuilder private var savedSection: some View {
        ConnectionSearchRow()
        if browse.saved.stops.isEmpty {
            Text("Type a route, a stop name or number, or a bus number. Stops you star are kept here.")
                .font(.subheadline).foregroundStyle(.secondary)
        } else {
            Section("Saved stops") {
                ForEach(browse.saved.stops, id: \.id) { saved in
                    savedRow(saved)
                }
            }
        }
        if let notice = browse.notice {
            Text(notice).font(.footnote).foregroundStyle(.orange)
        }
    }

    // A saved stop the stops file no longer has is said so, and a tap takes it out.
    @ViewBuilder private func savedRow(_ saved: SavedStop) -> some View {
        let gone = site.stops.value.map { $0.place(forStop: saved.id) == nil } ?? false
        Button {
            if gone {
                browse.removeSaved(saved.id)
            } else {
                browse.openStop(number: saved.id)
                dismiss()
            }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "star.fill").foregroundStyle(.yellow).frame(width: 42)
                VStack(alignment: .leading, spacing: 2) {
                    Text(saved.name).font(.headline).lineLimit(2)
                    if gone {
                        Text("Not in RTD's schedule now. Tap to remove").font(.subheadline).foregroundStyle(.orange)
                    } else if !saved.sub.isEmpty {
                        Text(saved.sub).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
        }
        .buttonStyle(.plain)
        .swipeActions { Button("Remove", role: .destructive) { browse.removeSaved(saved.id) } }
    }
}
