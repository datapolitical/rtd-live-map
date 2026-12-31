import Foundation

// Finding a route, a bus or a stop: public/find.mjs as plain functions. Nothing here touches the screen or the
// network; the tests run the same examples as the web's own tests (shared/fixtures/rules.json).

enum DelayBand: String, Equatable {
    case ontime, late, early

    // display.mjs delayBand: within a minute either way is on time.
    init?(minutes: Int?) {
        guard let minutes else { return nil }
        if abs(minutes) <= 1 { self = .ontime }
        else { self = minutes > 0 ? .late : .early }
    }

    // display.mjs DELAY_COLOURS and DIM_COLOUR: a badge's fill and text colour (hex) for each band; nil is "delay not
    // known". Colour by delay on the map and the legend in the settings both read this.
    static func hex(_ band: DelayBand?) -> (fill: String, ink: String) {
        switch band {
        case .ontime: return ("3FB27F", "04140D")
        case .late: return ("E5534B", "FFFFFF")
        case .early: return ("4A9EFF", "04101F")
        case nil: return ("4A443D", "CFC6B8")
        }
    }
}

extension Vehicle {
    var delayBand: DelayBand? { DelayBand(minutes: delayMinutes) }
}

// What the map's options let through (map.js shownByOptions): Platte's yard is always a count marker,
// the other known garages only when the setting says so.
struct MapOptions: Equatable {
    var showGarageVehicles = false
    var combineBadges = false
    var colourByDelay = false
    var showDebugInfo = true

    func shows(_ vehicle: Vehicle) -> Bool {
        vehicle.garageName != "Platte" && (showGarageVehicles || !vehicle.atGarage)
    }
}

enum Words {
    // find.mjs norm and wordsOf.
    static func norm(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    static func words(_ value: String) -> [String] {
        norm(value).split(whereSeparator: { !($0.isASCII && ($0.isLetter || $0.isNumber)) }).map(String.init)
    }

    // localeCompare(b, "en", { numeric: true }) for route ids and fleet numbers.
    static func natural(_ a: String, _ b: String) -> ComparisonResult {
        a.compare(b, options: [.numeric, .caseInsensitive], range: nil, locale: Locale(identifier: "en"))
    }

    static func before(_ a: String, _ b: String) -> Bool { natural(a, b) == .orderedAscending }
}

// MARK: Routes

struct RouteGroup {
    let id: String
    var ids: Set<String>
    var keys: Set<String>
    var longName = ""
    var count = 0
    var idCounts: [(id: String, count: Int)] = []
    var nameWords: [String] = []
    var rail = false
    var label = ""
}

struct RouteCatalog {
    var groups: [RouteGroup] = []
    var byId: [String: Int] = [:]

    // find.mjs buildCatalog: one entry per real route (an alias is folded into the route it stands for),
    // `vehicles` being the ones that count as out.
    static func build(routes: [String: Route], vehicles: [Vehicle]) -> RouteCatalog {
        var catalog = RouteCatalog()
        func group(_ id: String) -> Int {
            if let at = catalog.byId[id] { return at }
            catalog.groups.append(RouteGroup(id: id, ids: [id], keys: [Words.norm(id)]))
            let at = catalog.groups.count - 1
            catalog.byId[id] = at
            return at
        }
        struct Row { let id: String; let short: String; let long: String; let real: String }
        var rows: [Row] = []
        if routes.isEmpty {
            for key in Paint.knownKeys { rows.append(Row(id: key, short: key, long: "", real: key)) }
        } else {
            for (id, route) in routes { rows.append(Row(id: id, short: route.shortName ?? route.label, long: route.name, real: route.alias ?? id)) }
        }
        rows.sort { Words.before($0.id, $1.id) }
        for row in rows {
            let at = group(row.real)
            catalog.groups[at].ids.insert(row.id)
            catalog.byId[row.id] = at
            catalog.groups[at].keys.insert(Words.norm(row.id))
            catalog.groups[at].keys.insert(Words.norm(row.short.isEmpty ? row.id : row.short))
            // The real route's own name wins over an alias's.
            if !row.long.isEmpty, row.id == row.real || catalog.groups[at].longName.isEmpty {
                catalog.groups[at].longName = row.long
            }
        }
        for vehicle in vehicles {
            let id = vehicle.line
            if id.isEmpty { continue }
            let at = catalog.byId[id] ?? group(id)
            catalog.groups[at].count += 1
            if let slot = catalog.groups[at].idCounts.firstIndex(where: { $0.id == id }) {
                catalog.groups[at].idCounts[slot].count += 1
            } else {
                catalog.groups[at].idCounts.append((id, 1))
            }
        }
        for at in catalog.groups.indices {
            let id = catalog.groups[at].id
            catalog.groups[at].nameWords = Words.words(catalog.groups[at].longName)
            catalog.groups[at].rail = routes[id]?.isRail ?? false
            var label = id
            var best = catalog.groups[at].idCounts.first(where: { $0.id == id })?.count ?? 0
            for entry in catalog.groups[at].idCounts where entry.count > best {
                label = entry.id
                best = entry.count
            }
            catalog.groups[at].label = label
        }
        return catalog
    }

    func isRail(_ routeId: String, routes: [String: Route]) -> Bool { routes[routeId]?.isRail ?? false }
}

struct RouteRow: Equatable {
    let rank: Int
    let id: String
    let label: String
    let longName: String
    let count: Int
    var pickable: Bool { count > 0 }
}

struct BusRow: Equatable {
    let rank: Int
    let vehicleId: String
    let number: String
    let routeId: String
    let guessed: Bool
    let parked: Bool
    let kind: String
}

struct StopRow: Equatable {
    let rank: Int
    let place: StopPlace
    let number: String?
    let distance: Double
}

enum FindRow: Equatable {
    case route(RouteRow)
    case bus(BusRow)
    case stop(StopRow)

    // A key the tests and the screens use to say which row is which.
    var key: String {
        switch self {
        case .route(let row): return "route:\(row.id)"
        case .bus(let row): return "bus:\(row.vehicleId)"
        case .stop(let row): return "stop:\(row.place.id)"
        }
    }
}

enum Find {
    static let maxRows = 6
    static let minBusRows = 2
    static let minStopRows = 3
    static let maxTrips = 4

    // 0: the typed text is the route's id or short name; 1: it starts one; 2: every typed word starts a word
    // of the long name. Never matched on one character. nil: no match.
    private static func routeRank(_ group: RouteGroup, _ query: String, _ queryWords: [String]) -> Int? {
        var starts = false
        for key in group.keys {
            if key == query { return 0 }
            if key.hasPrefix(query) { starts = true }
        }
        if starts { return 1 }
        if query.count >= 2, !queryWords.isEmpty,
           queryWords.allSatisfy({ typed in group.nameWords.contains { $0.hasPrefix(typed) } }) { return 2 }
        return nil
    }

    // Routes matching the query, best first; the ones with a vehicle out come before the ones with none, within a rank.
    static func searchRoutes(_ catalog: RouteCatalog, _ text: String) -> [RouteRow] {
        let query = Words.norm(text)
        if query.isEmpty { return [] }
        let queryWords = Words.words(query)
        var rows: [RouteRow] = []
        for group in catalog.groups {
            guard let rank = routeRank(group, query, queryWords) else { continue }
            rows.append(RouteRow(rank: rank, id: group.id, label: group.label, longName: group.longName, count: group.count))
        }
        return rows.sorted { a, b in
            if a.rank != b.rank { return a.rank < b.rank }
            if a.pickable != b.pickable { return a.pickable }
            return Words.before(a.id, b.id)
        }
    }

    // A vehicle's fleet number (a train's id without its "~tag"); "" for the long ids some feeds name vehicles by.
    static func fleetNumber(_ vehicle: Vehicle) -> String {
        let id = vehicle.number
        guard (1...8).contains(id.count), id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return "" }
        return id
    }

    // Vehicles whose fleet number is the typed digits or starts with them (two digits or more), exact first.
    static func searchBuses(_ vehicles: [Vehicle], _ text: String, routes: [String: Route]) -> [BusRow] {
        let query = Words.norm(text)
        guard query.count >= 2, query.allSatisfy({ $0.isASCII && $0.isNumber }) else { return [] }
        var seen = Set<String>()
        var rows: [BusRow] = []
        for vehicle in vehicles {
            let number = fleetNumber(vehicle)
            if number.isEmpty || !number.hasPrefix(query) || seen.contains(vehicle.id) { continue }
            seen.insert(vehicle.id)
            let routeId = vehicle.line
            let kind = routeId.isEmpty ? "Vehicle" : ((routes[routeId]?.isRail ?? false) ? "Train" : "Bus")
            rows.append(BusRow(rank: number == query ? 0 : 1, vehicleId: vehicle.id, number: number, routeId: routeId,
                               guessed: vehicle.isGuess, parked: vehicle.atGarage, kind: kind))
        }
        return rows.sorted { a, b in
            if a.rank != b.rank { return a.rank < b.rank }
            return Words.before(a.number, b.number)
        }
    }

    // find.mjs findResults: routes first, then buses by fleet number, then stops (already ranked), `limit` rows in all.
    // When several kinds match, at least minBusRows go to buses and minStopRows to stops.
    static func results(query: String, routes: [String: Route], vehicles: [Vehicle], stops: [StopRow] = [],
                        counted: (Vehicle) -> Bool = { _ in true }, limit: Int = maxRows) -> [FindRow] {
        let catalog = RouteCatalog.build(routes: routes, vehicles: vehicles.filter(counted))
        let found = searchRoutes(catalog, query)
        let buses = searchBuses(vehicles, query, routes: routes)
        let stopKeep = min(stops.count, minStopRows)
        let routeTake = max(0, min(found.count, limit - min(buses.count, minBusRows) - stopKeep))
        let busTake = max(0, min(buses.count, limit - routeTake - stopKeep))
        let stopTake = max(0, limit - routeTake - busTake)
        var rows: [FindRow] = []
        rows += found.prefix(routeTake).map { FindRow.route($0) }
        rows += buses.prefix(busTake).map { FindRow.bus($0) }
        rows += stops.prefix(stopTake).map { FindRow.stop($0) }
        return rows
    }

    // What Enter picks: the first row that can be picked (a route with no vehicle out cannot).
    static func firstPickable(_ rows: [FindRow]) -> FindRow? {
        rows.first { row in
            if case .route(let route) = row { return route.pickable }
            return true
        }
    }

    static func countOut(_ vehicles: [Vehicle], ids: Set<String>, counted: (Vehicle) -> Bool) -> Int {
        vehicles.filter { counted($0) && ids.contains($0.line) }.count
    }

    // "8 out now", "none out now"; without "now" when the app is not showing live data.
    static func outWords(_ count: Int, live: Bool) -> String {
        (count > 0 ? "\(count) out" : "none out") + (live ? " now" : "")
    }

    // Vehicles on one trip pattern share this key: the direction the relay names and the headsign.
    static func tripGroupKey(_ vehicle: Vehicle) -> String {
        "\(Words.norm(vehicle.directionName))|\(Words.norm(vehicle.destination))"
    }

    // find.mjs tripsToRequest: one trip per distinct direction and headsign among the route's own vehicles, the
    // groups with the most vehicles first, the freshest vehicle of each standing for it.
    static func tripsToRequest(_ vehicles: [Vehicle], taken: Set<String> = [], budget: Int = maxTrips) -> [(key: String, trip: String)] {
        struct Group { var n = 0; var best: Vehicle? }
        var groups: [String: Group] = [:]
        for vehicle in vehicles where !vehicle.trip.isEmpty {
            let key = tripGroupKey(vehicle)
            var group = groups[key] ?? Group()
            group.n += 1
            if let best = group.best {
                let newer = vehicle.reported - best.reported
                if newer > 0 || (newer == 0 && vehicle.trip < best.trip) { group.best = vehicle }
            } else {
                group.best = vehicle
            }
            groups[key] = group
        }
        let ordered = groups.filter { !taken.contains($0.key) }.sorted { a, b in
            a.value.n != b.value.n ? a.value.n > b.value.n : a.key < b.key
        }
        return ordered.prefix(max(0, budget)).compactMap { entry in
            entry.value.best.map { (entry.key, $0.trip) }
        }
    }
}
