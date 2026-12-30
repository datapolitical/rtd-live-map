import Foundation
import CoreLocation

// Finding things and showing one route alone: public/find-ui.mjs.

extension BrowseModel {
    // Whether the app is showing live data, for the "now" in "8 out now" (find.mjs dataIsLive).
    var dataIsLive: Bool { live.link == .connected || live.link == .example }

    // The rows for what is typed: routes, then buses by fleet number, then stops, in the website's order.
    func findRows(_ query: String) -> [FindRow] {
        guard let fleet = live.fleet else { return [] }
        let near = view.map { CLLocationCoordinate2D(latitude: ($0.south + $0.north) / 2, longitude: ($0.west + $0.east) / 2) }
        let stops = StopSearch.search(site.stops.value, query, near: near)
        let current = options
        return Find.results(query: query, routes: fleet.routes, vehicles: Array(fleet.vehicles.values), stops: stops,
                            counted: { current.shows($0) })
    }

    // The words "N out now" for a route row.
    func outText(_ count: Int) -> String { Find.outWords(count, live: dataIsLive) }

    // A bus picked anywhere (the map, the search, a station's list): on another route than the one shown, that
    // route's filter would hide it, so the filter goes first.
    func pickVehicle(_ id: String) {
        if let filter, let vehicle = live.fleet?.vehicles[id], !filter.ids.contains(vehicle.line) {
            clearRoute(restore: false)
        }
        live.select(id)
    }

    // MARK: A route

    func pickRoute(_ id: String) {
        guard let fleet = live.fleet else { return }
        let counted = fleet.vehicles.values.filter { options.shows($0) }
        let catalog = RouteCatalog.build(routes: fleet.routes, vehicles: counted)
        guard let at = catalog.byId[id] else { return }
        let group = catalog.groups[at]
        let vehicles = counted.filter { group.ids.contains($0.line) }
        guard !vehicles.isEmpty else { return }   // the row said none out: nothing to show
        // The view to go back to is the one before the first pick; picking again after the rider moved it starts over.
        if filter == nil || movedByHand { priorView = currentView() }
        clearLines()
        live.select(nil)
        closeStop()
        clearDeparturePick()
        if let hub = pickedHub {
            expanded.remove(hub)
            pickedHub = nil
        }
        filter = RouteFilter(id: group.id, ids: group.ids, label: group.label,
                             colorKey: fleet.routes[group.id]?.colorKey ?? group.id, longName: group.longName)
        movedByHand = false
        command = MapCommand(.route, vehicles.map(\.coordinate))
        syncLines(fleet: fleet)
    }

    // The Clear button. Back to the view the rider had, unless they moved the map themselves since.
    func clearRoute(restore: Bool = true) {
        guard filter != nil else { return }
        let prior = priorView
        let moved = movedByHand
        priorView = nil
        clearLines()
        filter = nil
        if restore, !moved, let prior, prior.count == 4 {
            command = MapCommand(.region, [CLLocationCoordinate2D(latitude: prior[0], longitude: prior[1]),
                                           CLLocationCoordinate2D(latitude: prior[2], longitude: prior[3])])
        }
    }

    private func currentView() -> [Double]? {
        guard let view else { return nil }
        return [(view.south + view.north) / 2, (view.west + view.east) / 2, view.north - view.south, view.east - view.west]
    }

    // "8 out now · 6 on time · 1 late · 1 early" (find-ui.mjs renderChip).
    func routeSummary(_ fleet: Fleet?) -> String {
        guard let filter, let fleet else { return "" }
        let mine = fleet.vehicles.values.filter { options.shows($0) && filter.ids.contains($0.line) }
        var bands: [DelayBand: Int] = [:]
        for vehicle in mine { if let band = vehicle.delayBand { bands[band, default: 0] += 1 } }
        var parts = [Find.outWords(mine.count, live: dataIsLive)]
        if let n = bands[.ontime], n > 0 { parts.append("\(n) on time") }
        if let n = bands[.late], n > 0 { parts.append("\(n) late") }
        if let n = bands[.early], n > 0 { parts.append("\(n) early") }
        return parts.joined(separator: " · ")
    }

    var routeName: String {
        guard let filter else { return "" }
        return filter.longName.isEmpty ? "Route \(filter.label)" : filter.longName
    }

    // MARK: The route's line, one for each direction and headsign

    func clearLines() {
        takenLines = [:]
        live.forgetLines()
    }

    func syncLines(fleet: Fleet?) {
        guard let filter, let fleet else { return }
        let mine = fleet.vehicles.values.filter { options.shows($0) && filter.ids.contains($0.line) }
        let budget = Find.maxTrips - takenLines.count
        guard budget > 0 else { return }
        for ask in Find.tripsToRequest(mine, taken: Set(takenLines.keys), budget: budget) {
            takenLines[ask.key] = ask.trip
            live.requestLine(trip: ask.trip)
        }
    }

    // The lines to draw: the groups whose trip has come back with a path.
    func routeLines() -> [RouteLine] {
        guard let filter else { return [] }
        return takenLines.sorted { $0.key < $1.key }.compactMap { key, trip in
            guard let rows = live.lineStops[trip] else { return nil }
            let path = rows.path
            return path.count >= 2 ? RouteLine(key: key, colorKey: filter.colorKey, points: path) : nil
        }
    }
}
