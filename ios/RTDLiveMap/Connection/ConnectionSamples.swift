#if DEBUG
import Foundation
import CoreLocation

// Made-up buses, stops and answers for "Will I make my connection?": the `-SampleConnection NAME` launch argument (after
// -SampleFleet) and the CI screenshots. No network, nothing live. Bus 6142 on Colfax is the one the rider is on; the 0 and
// the 20 are the ones to catch. The times are relative to one moment, fixed at launch, so a screenshot is the same
// whenever it is taken.
//   pick     the list of what can be caught, from bus 6142
//   mine     "Which bus are you on?", with the rider on Colfax (use -SampleRider colfax)
//   plenty   followed: the 0 leaves 7 minutes after bus 6142 gets there
//   doubt    followed: the 20 leaves half a minute after, and the next 20 is offered
//   there    followed: bus 6142 has got there, the 0 is still to come
//   left     followed: the 0 has gone
enum SampleConnection {
    static let epoch = Date().timeIntervalSince1970
    static let ownTrip = SampleFleet.trip("6142")

    private struct Leg {
        let from: CLLocationCoordinate2D
        let to: CLLocationCoordinate2D
        let stop: String
    }

    private static var colfax: [Arrival] { SampleFleet.stops(now: epoch) }

    // The stops of a trip: bus 6142's own twenty along Colfax, and a few for each of the other buses from where it is to
    // the stop where the rider would catch it.
    static func stops(trip: String, now: TimeInterval) -> [Arrival] {
        if trip == ownTrip {
            return colfax.map { stop in
                var row = stop
                row.predictedArrival = stop.predicted ? stop.time : nil
                return row
            }
        }
        let legs: [String: Leg] = [
            SampleFleet.trip("6202"): Leg(from: CLLocationCoordinate2D(latitude: 39.7352, longitude: -104.9877), to: crossing(8), stop: "20009"),
            SampleFleet.trip("6263"): Leg(from: CLLocationCoordinate2D(latitude: 39.7455, longitude: -104.9982), to: crossing(9), stop: "20010")
        ]
        guard let leg = legs[trip] else { return [] }
        return (0...4).map { index in
            let t = Double(index) / 4
            let last = index == 4
            return Arrival(id: index + 1, stop: last ? "Crossing" : "Stop \(index + 1)", time: epoch + 60 * Double(index + 1), predicted: true,
                           stopId: last ? leg.stop : "X\(trip)\(index)",
                           latitude: leg.from.latitude + (leg.to.latitude - leg.from.latitude) * t,
                           longitude: leg.from.longitude + (leg.to.longitude - leg.from.longitude) * t,
                           scheduled: nil, status: "SCHEDULED", predictedArrival: epoch + 60 * Double(index + 1), predictedDeparture: nil)
        }
    }

    // Where bus 6142's stop number `index` (counting from 0) is, with the stop for the other bus a few metres off it.
    private static func crossing(_ index: Int) -> CLLocationCoordinate2D {
        let row = colfax[index]
        return CLLocationCoordinate2D(latitude: (row.latitude ?? 39.74) + 0.0003, longitude: row.longitude ?? -104.99)
    }

    static func stopsFile() -> StopsFile {
        func pattern(_ route: String, _ head: String) -> TripPattern { TripPattern(route: route, head: head, last: "99999", closed: []) }
        let places = SampleSite.places
        var byStop: [String: Int] = [:]
        for (index, place) in places.enumerated() { for id in place.ids { byStop[id] = index } }
        let runs = [
            StopsFile.Run(first: 96142, last: 96143, pattern: pattern("15", "East Colfax")),
            StopsFile.Run(first: 96201, last: 96202, pattern: pattern("0", "Broadway Station")),
            StopsFile.Run(first: 96263, last: 96265, pattern: pattern("20", "Aurora"))
        ]
        return StopsFile(feed: "sample", places: places, runs: runs, byStop: byStop)
    }

    static func near() -> NearFile {
        let first = crossing(8)
        let second = crossing(9)
        let base = SampleSite.near()
        return NearFile(routes: ["15", "0", "20"], places: base.places + [
            NearPlace(latitude: first.latitude, longitude: first.longitude, ids: ["20009"], codes: [2]),
            NearPlace(latitude: second.latitude, longitude: second.longitude, ids: ["20010"], codes: [4])
        ])
    }

    // The relay's answer for the stops being watched, for each of the sample names.
    static func message(_ nowMs: Double, name: String) -> StopsMessage {
        func call(_ trip: String, _ offset: Double, _ route: String) -> StopCall {
            StopCall(trip: trip, time: epoch + offset, route: route)
        }
        var stops: [String: StopTimes] = [:]
        switch name {
        case "there":
            stops["S9"] = StopTimes(times: [])
            stops["20009"] = StopTimes(times: [call(SampleFleet.trip("6202"), 300, "0")])
        case "left":
            stops["S9"] = StopTimes(times: [call(ownTrip, 250, "15")])
            stops["20009"] = StopTimes(times: [])
        case "doubt":
            stops["S10"] = StopTimes(times: [call(ownTrip, 340, "15")])
            stops["20010"] = StopTimes(times: [call(SampleFleet.trip("6263"), 405, "20"), call("96264", 1105, "20")])
        default:
            stops["S9"] = StopTimes(times: [call(ownTrip, 250, "15")])
            stops["S10"] = StopTimes(times: [call(ownTrip, 340, "15")])
            stops["20009"] = StopTimes(times: [call(SampleFleet.trip("6202"), 705, "0")])
            stops["20010"] = StopTimes(times: [call(SampleFleet.trip("6263"), 405, "20"), call("96264", 1105, "20")])
        }
        return StopsMessage(at: nowMs, feed: nowMs / 1000 - 8, stops: stops, problem: false, receivedAt: nowMs)
    }

    // The pair for the followed screens.
    static func pair(_ name: String) -> ConnectionPair {
        let mine = ConnectionBus(trip: ownTrip, route: "15", head: "East Colfax")
        let colfax = Self.colfax
        func bus(_ trip: String, _ route: String, _ head: String) -> ConnectionBus { ConnectionBus(trip: trip, route: route, head: head) }
        func place(_ index: Int) -> PairStop {
            let row = colfax[index]
            return PairStop(stopId: row.stopId, stopName: row.stop, latitude: row.latitude ?? 0, longitude: row.longitude ?? 0)
        }
        func to(_ id: String, _ index: Int) -> PairTo {
            PairTo(stopId: id, latitude: crossing(index).latitude, longitude: crossing(index).longitude)
        }
        switch name {
        case "doubt":
            return ConnectionPair(mine: mine, theirs: bus(SampleFleet.trip("6263"), "20", "Aurora"), at: place(9), to: to("20010", 9),
                                  walk: 35, arrive: epoch + 340, leave: epoch + 405)
        case "there":
            return ConnectionPair(mine: mine, theirs: bus(SampleFleet.trip("6202"), "0", "Broadway Station"), at: place(8), to: to("20009", 8),
                                  walk: 35, arrive: epoch + 20, leave: epoch + 300)
        case "left":
            return ConnectionPair(mine: mine, theirs: bus(SampleFleet.trip("6202"), "0", "Broadway Station"), at: place(8), to: to("20009", 8),
                                  walk: 35, arrive: epoch + 250, leave: epoch - 200)
        default:
            return ConnectionPair(mine: mine, theirs: bus(SampleFleet.trip("6202"), "0", "Broadway Station"), at: place(8), to: to("20009", 8),
                                  walk: 35, arrive: epoch + 250, leave: epoch + 705)
        }
    }

    // Called once from the map screen, after the sample site and the rider are in place.
    @MainActor
    static func start(_ connection: ConnectionModel, live: LiveModel, browse: BrowseModel) {
        guard let name = SampleSite.argument("-SampleConnection") else { return }
        browse.site.stops = .ready(stopsFile())
        browse.site.near = .ready(near())
        connection.sample = { ms in message(ms, name: name) }
        switch name {
        case "pick":
            if let own = live.fleet?.vehicles["6142"] { connection.begin(with: own) }
        case "mine":
            connection.begin()
        default:
            connection.startFollowing(pair(name))
        }
        connection.tick()
    }
}
#endif
