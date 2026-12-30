import Foundation
import CoreLocation

// A stop found by the search, or picked on a bus's list: its card, its buses with their minutes, a ring on the
// map, the star that saves it on this phone, its photo. public/map.js openStop / closeStop / syncStopCard.
// None of it needs the rider's position.

extension BrowseModel {
    // The stop's card is open and nothing is in front of it (a bus's card is).
    var stopCardShown: Bool { stop != nil && live.selection == nil }

    func openStop(_ place: StopPlace) {
        live.select(nil)
        clearDeparturePick()
        if let hub = pickedHub {
            expanded.remove(hub)
            pickedHub = nil
        }
        stop = StopPick(place: place)
        notice = nil
        site.needPhotos()
        stopFeed.stop()      // a connection of its own for each stop: an answer for the one before is never taken for this one's
        syncStopFeed()
        command = MapCommand(.found, [place.coordinate])
        let id = place.id
        Task { [weak self] in
            do { try await Task.sleep(for: .seconds(Self.stopWaitSeconds)) } catch { return }
            guard let self, self.stop?.place.id == id, self.stop?.message == nil else { return }
            self.stop?.late = true
        }
        syncHubFold()
    }

    // A stop by its number (a saved one, or the one on a bus's list): the stops file is fetched if it is not here yet.
    func openStop(number: String) {
        Task { [weak self] in
            guard let self else { return }
            guard let file = await self.site.loadStops() else {
                self.notice = "Couldn't load that stop right now"
                return
            }
            guard let place = file.place(forStop: number) else {
                self.notice = "That stop isn't in RTD's schedule now"
                return
            }
            self.openStop(place)
        }
    }

    func closeStop() {
        guard stop != nil else { return }
        stop = nil
        stopFeed.stop()
        syncHubFold()
    }

    func syncStopFeed() {
        guard active, let stop else {
            stopFeed.stop()
            return
        }
        stopFeed.watch(Array(stop.place.ids.prefix(Arrivals.maxWatchIds)))
    }

    // What comes next at the open stop: nil when there is nothing to go by (no answer, an old one, a stops file that
    // is out of date), an empty list when RTD's feed has nothing coming. `waiting` while the answer is on its way.
    enum StopList: Equatable {
        case waiting
        case unavailable
        case ready([Departure])
    }

    func stopList(fleet: Fleet?) -> StopList? {
        guard let stop else { return nil }
        guard let message = stop.message else { return stop.late ? .unavailable : .waiting }
        let vehicles: [Vehicle] = fleet.map { Array($0.vehicles.values) } ?? []
        let liveTrips = Set(vehicles.filter { !$0.trip.isEmpty && !$0.uncertain }.map(\.trip))
        guard let list = Departures.at(place: stop.place, file: site.stops.value, message: message, nowMs: nowMs,
                                       liveTrips: liveTrips) else { return .unavailable }
        return .ready(list)
    }

    // MARK: Saved stops (on this phone only)

    func toggleSaved(_ place: StopPlace) {
        saved.toggle(place)
        persistSaved()
    }

    func removeSaved(_ id: String) {
        saved.remove(id)
        persistSaved()
    }

    private func persistSaved() {
        if let text = saved.text { store.set(text, forKey: SavedStopList.key) }
        else { store.removeObject(forKey: SavedStopList.key) }
    }

    // MARK: Photo (one stop only: a station of several has none here)

    func photo(for place: StopPlace) -> StopPhoto? {
        place.ids.count == 1 ? site.photos.value?.photo(for: place.id) : nil
    }
}
