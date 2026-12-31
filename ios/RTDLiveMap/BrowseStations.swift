import Foundation
import CoreLocation

// Union Station, Civic Center and Decatur-Federal: their boxes along the top, their count markers on the map, the
// departures where the rider is, and the minutes on the buses near the rider. public/map.js (hubs, the strip,
// arrival minutes) and departures.mjs.

struct DeparturesView: Equatable {
    var groups: [DepartureGroup]
    var list: [Departure]
}

struct StripSection: Identifiable, Equatable {
    let hub: Hub
    let vehicles: [Vehicle]
    let departures: DeparturesView?
    let folded: Bool          // a slim line with the station's name
    let foldedByOther: Bool   // folded because something else is open, not by its own timer
    let open: Bool            // the one station opened alone: its whole list
    var id: String { hub.id }
}

// One line of the strip. Folded names sit side by side, as on the web (a name that does not fit goes to the next line);
// an open box has a line of its own.
struct StripLine: Identifiable, Equatable {
    let sections: [StripSection]
    var id: String { sections.map(\.id).joined(separator: "+") }

    static func lines(_ sections: [StripSection]) -> [StripLine] {
        var groups: [[StripSection]] = []
        for section in sections {
            if section.folded, groups.last?.last?.folded == true { groups[groups.count - 1].append(section) }
            else { groups.append([section]) }
        }
        return groups.map { StripLine(sections: $0) }
    }
}

struct HubGroups {
    var assign: [String: Hub] = [:]
    var counts: [String: Int] = [:]
    var members: [String: [Vehicle]] = [:]
}

extension BrowseModel {
    // Something other than the stations is open: a bus, a departure, a stop, the search, a route. The boxes fold.
    var topOther: Bool {
        live.selection != nil || departurePick != nil || stop != nil || searchOpen || filter != nil
    }

    func hubCentreInView(_ hub: Hub) -> Bool {
        view?.contains(latitude: hub.latitude, longitude: hub.longitude) ?? false
    }

    // Which hub each of these vehicles belongs to: the one whose catchment holds it and whose centre is on screen.
    func hubGroups(_ list: [Vehicle]) -> HubGroups {
        var groups = HubGroups()
        groups.assign = Stations.assignments(list) { [self] hub in hubCentreInView(hub) }
        let byId = Dictionary(uniqueKeysWithValues: list.map { ($0.id, $0) })
        for (id, hub) in groups.assign {
            groups.counts[hub.id, default: 0] += 1
            if let vehicle = byId[id] { groups.members[hub.id, default: []].append(vehicle) }
        }
        return groups
    }

    // The vehicles the settings and the route shown let through.
    func shown(_ fleet: Fleet) -> [Vehicle] {
        fleet.vehicles.values.filter { options.shows($0) && (filter?.ids.contains($0.line) ?? true) }
    }

    // MARK: The rider at a station

    var stationHubId: String? {
        Hub.all.first { $0.hasDepartures && atStation[$0.id] == true }?.id
    }

    func updateStations() {
        var changed = false
        for hub in Hub.all where hub.hasDepartures {
            let before = atStation[hub.id] ?? false
            let after = Stations.nextAtStation(previous: before, position: rider?.coordinate, accuracy: rider?.accuracy,
                                               polygon: hub.catchment)
            if after == before { continue }
            atStation[hub.id] = after
            changed = true
            if after { boxes.open(hub.id, now: nowMs) }   // arriving: the box opens and shows departures
            else if departurePick?.hubId == hub.id { departurePick = nil }
        }
        if changed {
            syncStationFeed()
            updateFolded()
        }
    }

    // The predicted times for the station's own stops, only while the rider is at it.
    func syncStationFeed() {
        guard active, let hubId = stationHubId else {
            stationFeed.stop()
            stationMessage = nil
            stationWatching = nil
            return
        }
        guard let trips = site.stationTrips.value else {
            site.needStationTrips()
            return
        }
        if stationWatching != hubId {
            stationMessage = nil
            stationWatching = hubId
        }
        let ids = Array((trips.stations[hubId] ?? []).prefix(Arrivals.maxWatchIds))
        if ids.isEmpty { stationFeed.stop() } else { stationFeed.watch(ids) }
    }

    // What the box lists while the rider is at the station: nil unless they are, the times are fresh and the file is
    // loaded and recent enough. Then the box lists the station's vehicles instead.
    func departuresView(_ hub: Hub, fleet: Fleet?) -> DeparturesView? {
        guard hub.hasDepartures, atStation[hub.id] == true, stationWatching == hub.id,
              let trips = site.stationTrips.value, let message = stationMessage else { return nil }
        var liveTrips = Set<String>()
        var inside = Set<String>()
        for vehicle in fleet?.vehicles.values.map({ $0 }) ?? [] where !vehicle.trip.isEmpty {
            liveTrips.insert(vehicle.trip)
            if Stations.contains(hub, vehicle) { inside.insert(vehicle.trip) }
        }
        guard let result = trips.departures(stopIds: trips.stations[hub.id] ?? [], message: message, nowMs: nowMs,
                                            liveTrips: liveTrips, inStation: inside) else { return nil }
        return DeparturesView(groups: Departures.group(result.list), list: result.list)
    }

    // MARK: The boxes along the top

    func stripSections(fleet: Fleet?) -> [StripSection] {
        guard let fleet else { return [] }
        let groups = hubGroups(shown(fleet))
        let other = topOther
        let open = other ? foldOpenHub : pickedHub
        var sections: [StripSection] = []
        for hub in Hub.all {
            let count = groups.counts[hub.id] ?? 0
            let departures = departuresView(hub, fleet: fleet)
            guard hubCentreInView(hub), Stations.isVisible(hub, count: count) || departures != nil else { continue }
            let byOther = (other || open != nil) && hub.id != open
            let minimized = folded.contains(hub.id) && hub.id != open
            sections.append(StripSection(hub: hub,
                                         vehicles: Stations.sorted(groups.members[hub.id] ?? [], routes: fleet.routes),
                                         departures: departures, folded: byOther || minimized, foldedByOther: byOther,
                                         open: open == hub.id))
        }
        return sections
    }

    // The picked line's box: its group in the station's list.
    func pickedGroup(fleet: Fleet?) -> (hub: Hub, group: DepartureGroup)? {
        guard let pick = departurePick, let hub = Hub.named(pick.hubId),
              let view = departuresView(hub, fleet: fleet),
              let group = view.groups.first(where: { $0.key == pick.key }) else { return nil }
        return (hub, group)
    }

    // Tap a station (its count on the map, or its half of the box): its box shows the whole list and the map draws
    // its vehicles one by one. Again, or its close button, and both fold back.
    func tapHub(_ id: String) {
        boxes.open(id, now: nowMs)
        if topOther {
            let closing = foldOpenHub == id
            if let previous = foldOpenHub { expanded.remove(previous) }
            foldOpenHub = closing ? nil : id
            if !closing { expanded.insert(id) }
        } else {
            let folding = pickedHub == id
            if folding == expanded.contains(id) {
                if expanded.contains(id) { expanded.remove(id) } else { expanded.insert(id) }
            }
            pickedHub = folding ? nil : id
        }
        updateFolded()
    }

    // A box's own fold button, and the slim line that opens it again.
    func foldBox(_ id: String) {
        boxes.fold(id)
        updateFolded()
    }

    func unfoldBox(_ id: String) {
        boxes.open(id, now: nowMs)
        updateFolded()
    }

    // A touch or a scroll in a box: its countdown starts again.
    func touchBoxes() {
        for hub in Hub.all { boxes.touch(hub.id, now: nowMs) }
    }

    func pickDeparture(hub: String, key: String) {
        closeStop()
        live.select(nil)
        departurePick = DeparturePick(hubId: hub, key: key)
        pickedHub = nil
        if let previous = foldOpenHub {
            expanded.remove(previous)
            foldOpenHub = nil
        }
        syncHubFold()
    }

    func clearDeparturePick() {
        guard departurePick != nil else { return }
        departurePick = nil
        syncHubFold()
    }

    func updateFolded() {
        let next = Set(Hub.all.map(\.id).filter { boxes.isMinimized($0) })
        if next != folded { folded = next }
    }

    // The boxes fold when something else is picked and open again when it is closed.
    func syncHubFold() {
        let now = topOther
        if now == hubsFolded { return }
        hubsFolded = now
        if !now, let previous = foldOpenHub {
            expanded.remove(previous)
            foldOpenHub = nil
        }
    }

    // Once a second: each box's timer, and the picks that no longer hold (a station out of view, one the rider has left).
    func syncHubState(fleet: Fleet?, nowMs: Double) {
        syncHubFold()
        let groups = fleet.map { hubGroups(shown($0)) } ?? HubGroups()
        var inView = Set<String>()
        var hasDepartures = Set<String>()
        for hub in Hub.all {
            let departures = departuresView(hub, fleet: fleet) != nil
            let visible = Stations.isVisible(hub, count: groups.counts[hub.id] ?? 0)
            let shownNow = hubCentreInView(hub) && (visible || departures)
            if shownNow { inView.insert(hub.id) }
            if departures { hasDepartures.insert(hub.id) }
            boxes.update(hub.id, auto: !departures, now: nowMs)
        }
        if let id = pickedHub, !inView.contains(id) { pickedHub = nil }
        if let id = foldOpenHub, !inView.contains(id) { foldOpenHub = nil }
        if let pick = departurePick, !hasDepartures.contains(pick.hubId) { departurePick = nil }
        updateFolded()
    }

    // MARK: Minutes on the buses near the rider

    // Nothing runs until the rider's own position is known and the map is close enough to show minutes. The stops near
    // the rider come from near-stops.json, their predicted times over a second small connection.
    func syncNearby() {
        guard active, let rider, view?.showsMinutes == true else {
            nearFeed.stop()
            nearMessage = nil
            return
        }
        guard let file = site.near.value else {
            site.needNear()
            return
        }
        let next = Arrivals.choose(file.places, at: rider.coordinate, previous: chosen, routes: file.routes)
        if next != chosen { chosen = next }
        if next.ids.isEmpty {
            nearFeed.stop()
            nearMessage = nil
        } else {
            nearFeed.watch(next.ids)
        }
    }

    // Union Station and Civic Center: dozens of buses share a few gates and most end their trip there, so minutes
    // to the gates pile up unreadably. The station's own gates carry no minutes; the street stops around it keep theirs.
    var minutesPlaces: [ChosenPlace] {
        let noMinutes = Hub.all.filter { $0.id == "union" || $0.id == "civic" }
        return (chosen?.ordered ?? []).filter { place in
            !noMinutes.contains { Stations.contains($0.catchment, latitude: place.latitude, longitude: place.longitude) }
        }
    }
}
