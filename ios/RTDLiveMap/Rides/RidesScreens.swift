import SwiftUI
import MapKit

// The sheet behind the small button: the calendar of rides, a day, statistics, usual trips, settings, diagnostics.
struct RidesRoot: View {
    @ObservedObject var hub: RidesHub
    let model: LiveModel
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack(path: $hub.path) {
            List {
                Section {
                    NavigationLink(value: RidesPage.calendar) { Label("Calendar of rides", systemImage: "calendar") }
                    NavigationLink(value: RidesPage.stats) { Label("Statistics", systemImage: "chart.bar") }
                } header: {
                    Text("Rides on this iPhone")
                } footer: {
                    Text(hub.settings.keepRides
                         ? "\(hub.store.book.rides.count) \(hub.store.book.rides.count == 1 ? "ride" : "rides") kept on this iPhone. Nothing is sent anywhere."
                         : "Rides are off. Tap \u{201C}I'm on this bus\u{201D} on a vehicle's card to start keeping them on this iPhone.")
                }
                Section("Usual trips") {
                    NavigationLink(value: RidesPage.trips) { Label("Today's usual trips", systemImage: "clock.arrow.circlepath") }
                    NavigationLink(value: RidesPage.settings) { Label("Trip suggestions and alerts", systemImage: "bell.badge") }
                }
                Section("If something is slow") {
                    NavigationLink(value: RidesPage.diagnostics) { Label("Diagnostics", systemImage: "stethoscope") }
                }
            }
            .navigationTitle("Rides")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .navigationDestination(for: RidesPage.self) { page in
                switch page {
                case .calendar: CalendarScreen(hub: hub)
                case .day(let key): DayScreen(hub: hub, key: key)
                case .stats: StatsScreen(hub: hub)
                case .edit(let id): EditRideScreen(hub: hub, id: id)
                case .trips: TripsScreen(hub: hub)
                case .settings: RidesSettingsScreen(hub: hub)
                case .diagnostics: DiagnosticsScreen(hub: hub, model: model)
                }
            }
        }
    }
}

// MARK: Calendar

struct CalendarScreen: View {
    @ObservedObject var hub: RidesHub
    @State private var year: Int
    @State private var month: Int

    init(hub: RidesHub, start: Date = Date()) {
        self.hub = hub
        let parts = Denver.calendar.dateComponents([.year, .month], from: start)
        _year = State(initialValue: parts.year ?? 2026)
        _month = State(initialValue: parts.month ?? 1)
    }

    private var weekdays: [String] {
        let symbols = Denver.calendar.veryShortWeekdaySymbols
        let first = Denver.calendar.firstWeekday - 1
        return Array(symbols[first...] + symbols[..<first])
    }

    var body: some View {
        let grid = MonthGrid.make(year: year, month: month, counts: hub.store.book.countsByDay())
        let today = Denver.key(Date())
        ScrollView {
            VStack(spacing: 12) {
                HStack {
                    Button { shift(-1) } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }
                        .accessibilityLabel("Previous month")
                    Spacer()
                    Text(MonthGrid.title(year: year, month: month)).font(.headline)
                    Spacer()
                    Button { shift(1) } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }
                        .accessibilityLabel("Next month")
                }
                HStack(spacing: 0) {
                    ForEach(Array(weekdays.enumerated()), id: \.offset) { _, name in
                        Text(name).font(.caption.weight(.semibold)).foregroundStyle(.secondary).frame(maxWidth: .infinity)
                    }
                }
                VStack(spacing: 6) {
                    ForEach(Array(grid.weeks.enumerated()), id: \.offset) { _, week in
                        HStack(spacing: 6) {
                            ForEach(Array(week.enumerated()), id: \.offset) { _, cell in
                                if let cell {
                                    NavigationLink(value: RidesPage.day(cell.key)) { dayCell(cell, today: cell.key == today) }
                                        .buttonStyle(.plain)
                                } else {
                                    Color.clear.frame(maxWidth: .infinity, minHeight: 46)
                                }
                            }
                        }
                    }
                }
                Text("Days are Denver days. A ride after midnight counts for the new day.")
                    .font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding()
        }
        .navigationTitle("Calendar")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func dayCell(_ cell: MonthGrid.Cell, today: Bool) -> some View {
        VStack(spacing: 2) {
            Text("\(cell.day)").font(.body.weight(today ? .bold : .regular))
            if cell.count > 0 {
                Text("\(cell.count)").font(.caption2.weight(.bold)).foregroundStyle(.white)
                    .padding(.horizontal, 6).background(Color.accentColor, in: Capsule())
            } else {
                Text(" ").font(.caption2)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 46)
        .background(today ? Color.accentColor.opacity(0.15) : Color(uiColor: .secondarySystemFill).opacity(cell.count > 0 ? 0.6 : 0.25),
                    in: RoundedRectangle(cornerRadius: 8))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(DayTitle.text(forKey: cell.key)), \(cell.count) \(cell.count == 1 ? "ride" : "rides")")
    }

    private func shift(_ months: Int) {
        let next = MonthGrid.shifted(year: year, month: month, by: months)
        year = next.year
        month = next.month
    }
}

// MARK: One day

struct DayScreen: View {
    @ObservedObject var hub: RidesHub
    let key: String

    var body: some View {
        let rides = hub.store.book.rides(onDay: key)
        List {
            if rides.isEmpty {
                Text("No rides on this day.").foregroundStyle(.secondary)
            }
            ForEach(rides) { ride in
                NavigationLink(value: RidesPage.edit(ride.id)) { RideRow(ride: ride) }
            }
            .onDelete { offsets in
                for offset in offsets { hub.store.remove(rides[offset].id) }
            }
            Section {
            } footer: {
                Text("Times are Denver time.")
            }
        }
        .navigationTitle(DayTitle.text(forKey: key))
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct RideRow: View {
    let ride: Ride

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            RouteBadge(route: Route(label: ride.routeLabel.isEmpty ? "?" : ride.routeLabel, name: "", isRail: false, colorKey: ride.colorKey),
                       guess: ride.routeGuessed)
            VStack(alignment: .leading, spacing: 2) {
                Text(Denver.clock(ride.boardedAt) + (ride.destination.isEmpty ? "" : " · " + ride.destination))
                    .font(.headline).lineLimit(2)
                Text(stopLine).font(.subheadline).foregroundStyle(.secondary)
                Text("Vehicle \(ride.vehicle)" + (ride.direction.isEmpty ? "" : " · " + ride.direction))
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private var stopLine: String {
        guard let stop = ride.boardingStop else { return "Boarding stop not worked out" }
        var text = "Boarded at " + stop.name
        if stop.inferred { text += " (worked out from the bus's position)" }
        if let leaving = ride.leavingStop { text += " · left at " + leaving.name + (leaving.inferred ? " (worked out)" : "") }
        return text
    }
}

// MARK: Edit one ride

struct EditRideScreen: View {
    @ObservedObject var hub: RidesHub
    let id: UUID
    @State private var ride: Ride?
    @State private var boarding = ""
    @State private var leaving = ""
    @State private var confirmDelete = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Group {
            if ride != nil {
                Form {
                    Section("Ride") {
                        DatePicker("Boarded", selection: Binding(get: { ride?.boardedAt ?? Date() }, set: { ride?.boardedAt = $0 }))
                            .environment(\.timeZone, Denver.calendar.timeZone)
                        TextField("Route", text: Binding(get: { ride?.routeLabel ?? "" }, set: { ride?.routeLabel = $0 }))
                        TextField("Going to", text: Binding(get: { ride?.destination ?? "" }, set: { ride?.destination = $0 }))
                        TextField("Boarding stop", text: $boarding)
                        TextField("Leaving stop (optional)", text: $leaving)
                        TextField("Note", text: Binding(get: { ride?.note ?? "" }, set: { ride?.note = $0 }))
                    }
                    Section {
                        Text(originText).font(.footnote).foregroundStyle(.secondary)
                    } footer: {
                        Text("Times are Denver time. A stop you type replaces one the app worked out.")
                    }
                    Section {
                        Button("Save changes") { save() }
                        Button("Delete this ride", role: .destructive) { confirmDelete = true }
                    }
                }
            } else {
                Text("This ride is gone.").foregroundStyle(.secondary)
            }
        }
        .navigationTitle("Ride")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            guard ride == nil, let found = hub.store.book.rides.first(where: { $0.id == id }) else { return }
            ride = found
            boarding = found.boardingStop?.name ?? ""
            leaving = found.leavingStop?.name ?? ""
        }
        .confirmationDialog("Delete this ride?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete ride", role: .destructive) {
                hub.store.remove(id)
                dismiss()
            }
            Button("Cancel", role: .cancel) {}
        }
    }

    private var originText: String {
        guard let ride else { return "" }
        let how = ride.origin == .suggestionConfirmed ? "after the app asked" : "by you"
        return "Vehicle \(ride.vehicle) · marked \(how)"
    }

    private func save() {
        guard var edited = ride else { return }
        edited.boardingStop = changed(edited.boardingStop, to: boarding)
        edited.leavingStop = changed(edited.leavingStop, to: leaving)
        hub.store.update(edited)
        dismiss()
    }

    // A name the rider typed replaces the app's own guess, and is no longer marked as worked out.
    private func changed(_ old: StopRef?, to text: String) -> StopRef? {
        let name = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty { return nil }
        guard let old else { return StopRef(name: name, id: nil, latitude: nil, longitude: nil, inferred: false) }
        if old.name == name { return old }
        return StopRef(name: name, id: nil, latitude: old.latitude, longitude: old.longitude, inferred: false)
    }
}

// MARK: Statistics

struct StatsScreen: View {
    @ObservedObject var hub: RidesHub
    private enum Choice: String, CaseIterable, Identifiable {
        case all = "All time", last30 = "Last 30 days", month = "This month", year = "This year", custom = "Choose dates"
        var id: String { rawValue }
    }
    @State private var choice = Choice.all
    @State private var from = Denver.addDays(Date(), -29)
    @State private var to = Date()

    private var range: StatsRange {
        switch choice {
        case .all: return .all
        case .last30: return .last30Days
        case .month: return .thisMonth
        case .year: return .thisYear
        case .custom: return .custom(Denver.key(from), Denver.key(to))
        }
    }

    var body: some View {
        let bounds = range.bounds(now: Date())
        let rides = hub.store.book.rides(from: bounds.first, to: bounds.last)
        let stats = RideStats.make(from: rides)
        List {
            Section {
                Picker("Dates", selection: $choice) {
                    ForEach(Choice.allCases) { Text($0.rawValue).tag($0) }
                }
                if choice == .custom {
                    DatePicker("From", selection: $from, displayedComponents: .date).environment(\.timeZone, Denver.calendar.timeZone)
                    DatePicker("To", selection: $to, displayedComponents: .date).environment(\.timeZone, Denver.calendar.timeZone)
                }
            } footer: {
                if let first = rides.first, let last = rides.last {
                    Text("First ride \(DayTitle.text(forKey: Denver.key(first.boardedAt))), last \(DayTitle.text(forKey: Denver.key(last.boardedAt))).")
                } else {
                    Text("No rides in these dates.")
                }
            }
            Section("Totals") {
                LabeledContent("Boardings", value: "\(stats.boardings)")
                LabeledContent("Riding days", value: "\(stats.ridingDays)")
                LabeledContent("Routes", value: "\(stats.routes.count)")
                LabeledContent("Vehicles", value: "\(stats.vehicles.count)")
            }
            if !stats.places.isEmpty {
                Section {
                    Map(initialPosition: .automatic) {
                        ForEach(stats.places) { place in
                            Annotation(place.exact ? place.name : "Near here", coordinate:
                                        CLLocationCoordinate2D(latitude: place.point.latitude, longitude: place.point.longitude)) {
                                Circle()
                                    .fill(place.exact ? Color.blue : Color.gray)
                                    .frame(width: CGFloat(10 + min(place.count, 8) * 2), height: CGFloat(10 + min(place.count, 8) * 2))
                                    .overlay(Circle().stroke(Color.white, lineWidth: 2))
                            }
                        }
                    }
                    .id(range)
                    .frame(height: 260)
                    .listRowInsets(EdgeInsets())
                    ForEach(stats.places.prefix(5)) { place in
                        LabeledContent(place.name, value: "\(place.count)")
                    }
                } header: {
                    Text("Where you boarded")
                } footer: {
                    Text("Grey markers are where the vehicle was, because the stop could not be told apart from its neighbours.")
                }
            }
            if !stats.routes.isEmpty {
                Section("Routes") {
                    ForEach(stats.routes) { tally in
                        HStack {
                            RouteBadge(route: Route(label: tally.label, name: "", isRail: false, colorKey: tally.colorKey))
                            Spacer()
                            Text("\(tally.count) \(tally.count == 1 ? "boarding" : "boardings")").foregroundStyle(.secondary)
                        }
                    }
                }
            }
            if !stats.vehicles.isEmpty {
                Section("Vehicles") {
                    Text(stats.vehicles.joined(separator: ", ")).font(.footnote)
                }
            }
        }
        .navigationTitle("Statistics")
        .navigationBarTitleDisplayMode(.inline)
    }
}
