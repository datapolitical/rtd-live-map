import Foundation
import CoreLocation

// What the map draws, put together from the vehicles, the settings, the route shown, the stations' folds and the
// minutes. One pure-looking pass per render (it only remembers which buses held their minutes).

extension BrowseModel {
    func scene(fleet: Fleet?, now: TimeInterval) -> MapScene {
        var scene = MapScene()
        scene.colourByDelay = options.colourByDelay
        scene.combineBadges = options.combineBadges
        scene.minutesOn = view?.showsMinutes ?? false
        scene.outlines = Hub.all.map { HubOutline(id: $0.id, points: $0.catchment) }
        scene.foundStop = stop?.place
        guard let fleet else { return scene }

        let list = shown(fleet)
        let groups = hubGroups(list)
        let selected = live.selection
        scene.vehicles = list.filter { vehicle in
            if vehicle.id == selected { return true }
            guard let hub = groups.assign[vehicle.id] else { return true }
            return expanded.contains(hub.id)
        }
        // The selected bus is always drawn, even when the settings or the route shown would hide it.
        if let selected, let vehicle = fleet.vehicles[selected], !scene.vehicles.contains(where: { $0.id == selected }) {
            scene.vehicles.append(vehicle)
        }
        scene.counts = countMarkers(fleet: fleet, groups: groups)
        scene.lines = routeLines()
        if let selected, let vehicle = fleet.vehicles[selected], case .ready(let rows) = live.stops, rows.path.count >= 2 {
            scene.hiddenLine = Find.tripGroupKey(vehicle)
        }
        scene.signs = minuteSigns(fleet: fleet, vehicles: scene.vehicles)
        return scene
    }

    // The count of vehicles in a station not drawn one by one, and Platte's yard (map.js hub markers, garage marker).
    private func countMarkers(fleet: Fleet, groups: HubGroups) -> [CountMarker] {
        var markers: [CountMarker] = []
        for hub in Hub.all {
            let count = groups.counts[hub.id] ?? 0
            guard hubCentreInView(hub), Stations.isVisible(hub, count: count) else { continue }
            markers.append(CountMarker(id: hub.id, kind: .hub, label: hub.mapLabel, count: count,
                                       latitude: hub.marker.latitude, longitude: hub.marker.longitude,
                                       open: expanded.contains(hub.id)))
        }
        if filter == nil {
            let yard = fleet.vehicles.values.filter { $0.atGarage && $0.garageName == "Platte" }
            if !yard.isEmpty {
                let latitude = yard.map(\.latitude).reduce(0, +) / Double(yard.count)
                let longitude = yard.map(\.longitude).reduce(0, +) / Double(yard.count)
                markers.append(CountMarker(id: "garage-Platte", kind: .garage, label: "Platte", count: yard.count,
                                           latitude: latitude, longitude: longitude, open: false))
            }
        }
        return markers
    }

    // MARK: Minutes on the buses

    // Which of three things the minutes are for: the line picked in a station's list, the open stop, or the stops
    // near the rider (map.js drawArrivals). Only close in, only on a bus that may carry them.
    private func minuteSigns(fleet: Fleet, vehicles: [Vehicle]) -> [String: MinutesSign] {
        guard view?.showsMinutes == true else {
            winners = []
            return [:]
        }
        let ms = nowMs
        var result: [String: MinutesSign] = [:]
        let carrying = vehicles.filter(Arrivals.mayCarry)

        if let picked = pickedGroup(fleet: fleet) {
            let hub = picked.hub
            for dep in picked.group.deps {
                guard let vehicle = carrying.first(where: { $0.trip == dep.trip }) else { continue }
                let place = ChosenPlace(index: -1, latitude: hub.latitude, longitude: hub.longitude, ids: [dep.stop],
                                        distance: 0, own: nil)
                if let sign = Arrivals.arrivalFor(dep.trip, places: [place], message: stationMessage, nowMs: ms, maxMinutes: 20) {
                    result[vehicle.id] = sign
                }
            }
            winners = []
            return result
        }

        if let stop, stopCardShown {
            let place = ChosenPlace(index: -1, latitude: stop.place.latitude, longitude: stop.place.longitude,
                                    ids: stop.place.ids, distance: 0, own: nil)
            for vehicle in carrying {
                if let sign = Arrivals.arrivalFor(vehicle.trip, places: [place], message: stop.message, nowMs: ms) {
                    result[vehicle.id] = sign
                }
            }
            winners = []
            return result
        }

        guard rider != nil, nearMessage != nil else {
            winners = []
            return [:]
        }
        let places = minutesPlaces
        var candidates: [(key: String, distance: Double, seconds: Double)] = []
        var found: [String: MinutesSign] = [:]
        for vehicle in carrying {
            guard let sign = Arrivals.arrivalFor(vehicle.trip, places: places, message: nearMessage, nowMs: ms) else { continue }
            found[vehicle.id] = sign
            candidates.append((vehicle.id, sign.distance ?? 0, sign.seconds))
        }
        winners = Arrivals.pickBubbles(candidates, previous: winners)
        for id in winners { result[id] = found[id] }
        return result
    }
}
