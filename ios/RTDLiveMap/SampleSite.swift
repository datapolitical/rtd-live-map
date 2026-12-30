#if DEBUG
import Foundation
import CoreLocation

// Made-up versions of the files the website publishes and of the predicted times the relay sends, for the
// `-SampleFleet` launch argument and the CI screenshots: no network, nothing live. The times are relative to now.
//
// Launch arguments (all after -SampleFleet): -SampleFind TEXT opens the search with TEXT typed; -SampleStop 10101 opens
// that stop's card; -SampleRoute 15 picks the route; -SampleRider colfax|union puts the rider there;
// -SampleColourByDelay; -SampleSettings; -SampleStreet starts close in; -SampleExpand union folds a station's
// vehicles out.
enum SampleSite {
    static let colfaxEast = StopPlace(id: "10101", name: "E Colfax Ave & Logan St", dir: "east", latitude: 39.7405,
                                      longitude: -104.9969, ids: ["10101"], gates: [:], routes: ["15"],
                                      words: StopSearch.words("E Colfax Ave & Logan St"))
    static let colfaxWest = StopPlace(id: "10102", name: "E Colfax Ave & Logan St", dir: "west", latitude: 39.7403,
                                      longitude: -104.9968, ids: ["10102"], gates: [:], routes: ["15"],
                                      words: StopSearch.words("E Colfax Ave & Logan St"))
    static let places = [
        colfaxEast, colfaxWest,
        StopPlace(id: "10110", name: "E Colfax Ave & Broadway", dir: "east", latitude: 39.7404, longitude: -104.9877,
                  ids: ["10110"], gates: [:], routes: ["15", "0"], words: StopSearch.words("E Colfax Ave & Broadway")),
        StopPlace(id: "10120", name: "E Colfax Ave & Grant St", dir: "east", latitude: 39.7405, longitude: -104.9835,
                  ids: ["10120"], gates: [:], routes: ["15"], words: StopSearch.words("E Colfax Ave & Grant St")),
        StopPlace(id: "10200", name: "16th St & Stout St", dir: "", latitude: 39.7479, longitude: -104.9951,
                  ids: ["10200"], gates: [:], routes: ["FREE", "43", "20"], words: StopSearch.words("16th St & Stout St"))
    ]

    static func stops() -> StopsFile {
        func pattern(_ route: String, _ head: String) -> TripPattern {
            TripPattern(route: route, head: head, last: "99999", closed: [])
        }
        let runs = [
            StopsFile.Run(first: 96142, last: 96143, pattern: pattern("15", "East Colfax")),
            StopsFile.Run(first: 96150, last: 96150, pattern: pattern("15", "Downtown")),
            StopsFile.Run(first: 96777, last: 96777, pattern: pattern("15", "East Colfax"))
        ]
        var byStop: [String: Int] = [:]
        for (index, place) in places.enumerated() { for id in place.ids { byStop[id] = index } }
        return StopsFile(feed: "sample", places: places, runs: runs, byStop: byStop)
    }

    static func near() -> NearFile {
        NearFile(routes: ["15"], places: [
            NearPlace(latitude: colfaxEast.latitude, longitude: colfaxEast.longitude, ids: ["10101"], codes: [0]),
            NearPlace(latitude: colfaxWest.latitude, longitude: colfaxWest.longitude, ids: ["10102"], codes: [1])
        ])
    }

    static let unionStops = ["34001", "34002", "34003"]

    static func stationTrips() -> StationTrips {
        func known(_ route: String, _ head: String, _ gate: String) -> StationTrips.Known {
            StationTrips.Known(route: route, head: head, gate: gate)
        }
        return StationTrips(
            stations: ["union": unionStops],
            byKey: [
                "94001|34001": known("A", "Denver Airport", "Track 5"),
                "95001|34001": known("A", "Denver Airport", "Track 5"),
                "94102|34002": known("E", "RidgeGate", "Track 2"),
                "94210|34002": known("W", "Jefferson County", "Track 3"),
                "95002|34002": known("D", "Littleton", "Track 1"),
                "95010|34003": known("20", "Aurora", "Gate B4"),
                "95011|34003": known("FREE", "Civic Center", "Gate B1")
            ],
            ends: [], feed: "sample")
    }

    static func photos() -> StopPhotoList {
        StopPhotoList(base: "https://example.invalid/stop-photos/", byId: ["10101": ("E Colfax Ave & Logan St", "east"), "S10": ("E Colfax Ave & Logan St", "east")])
    }

    private static func message(_ nowMs: Double, _ stops: [String: [(String, Double, String)]]) -> StopsMessage {
        var result: [String: StopTimes] = [:]
        for (id, calls) in stops {
            result[id] = StopTimes(times: calls.map { StopCall(trip: $0.0, time: nowMs / 1000 + $0.1, route: $0.2) }, skipped: [])
        }
        return StopsMessage(at: nowMs, feed: nowMs / 1000 - 8, stops: result, problem: false, receivedAt: nowMs)
    }

    // The stops on Colfax: buses 6142 and 6143 are coming (with a vehicle of their own), one more only in RTD's plan.
    static func colfaxMessage(_ nowMs: Double) -> StopsMessage {
        message(nowMs, [
            "10101": [(SampleFleet.trip("6142"), 95, "15"), (SampleFleet.trip("6143"), 260, "15"), ("96777", 610, "15")],
            "10102": [(SampleFleet.trip("6150"), 150, "15")]
        ])
    }

    static func unionMessage(_ nowMs: Double) -> StopsMessage {
        message(nowMs, [
            "34001": [("94001", 180, "A"), ("95001", 840, "A")],
            "34002": [("94102", 420, "E"), ("94210", 660, "W"), ("95002", 1080, "D")],
            "34003": [("95010", 540, "20"), ("95011", 300, "FREE")]
        ])
    }

    static let colfaxRider = RiderFix(latitude: 39.7406, longitude: -104.9970, accuracy: 20)
    static let unionRider = RiderFix(latitude: 39.7533, longitude: -105.0010, accuracy: 15)

    // The preferences the sample uses are its own and are emptied at every launch.
    static func store() -> UserDefaults {
        let defaults = UserDefaults(suiteName: "sample-screenshots") ?? .standard
        defaults.removePersistentDomain(forName: "sample-screenshots")
        return defaults
    }

    static func argument(_ name: String) -> String? {
        let arguments = CommandLine.arguments
        guard let at = arguments.firstIndex(of: name), at + 1 < arguments.count else { return nil }
        return arguments[at + 1]
    }

    static func flag(_ name: String) -> Bool { CommandLine.arguments.contains(name) }

    // The files and the answers, installed as if they had been downloaded and received.
    @MainActor
    static func install(into browse: BrowseModel) {
        browse.site.stops = .ready(stops())
        browse.site.near = .ready(near())
        browse.site.stationTrips = .ready(stationTrips())
        browse.site.photos = .ready(photos())
        for feed in [browse.nearFeed, browse.stationFeed, browse.stopFeed] { feed.offline = true }
        browse.sampleTick = { [weak browse] in
            guard let browse else { return }
            let now = Date().timeIntervalSince1970 * 1000
            browse.nearMessage = colfaxMessage(now)
            browse.stationMessage = unionMessage(now)
            if browse.stop != nil { browse.stop?.message = colfaxMessage(now) }
        }
        if flag("-SampleColourByDelay") { browse.options.colourByDelay = true }
    }

    // What the launch arguments ask for, once the map has laid itself out.
    @MainActor
    static func start(_ browse: BrowseModel) {
        switch argument("-SampleRider") {
        case "colfax": browse.riderFixed(colfaxRider)
        case "union": browse.riderFixed(unionRider)
        default: break
        }
        if let id = argument("-SampleStop"), let place = stops().place(forStop: id) { browse.openStop(place) }
        if let id = argument("-SampleRoute") { browse.pickRoute(id) }
        if let id = argument("-SampleExpand") { browse.tapHub(id) }
    }
}
#endif
