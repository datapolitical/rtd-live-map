import Foundation

struct Vehicle: Identifiable, Codable, Equatable {
    let id: String
    let route: String
    let trip: String
    let longitude: Double
    let latitude: Double
    var reported: TimeInterval
    let occupancy: Int?
    let destination: String
    let guessedRoute: String
    let atGarage: Bool
    let delay: Double?
    let uncertain: Bool
    // Column 13 (RTD's service direction, "Eastbound") and column 20 (the FreeRide end the relay names),
    // read the way public/relay.mjs reads them.
    var directionName: String = ""
    var freeRideTarget: String = ""
    // Column 19: which known garage a parked vehicle is at ("Platte" and others).
    var garageName: String = ""

    // A train's id comes in two forms: the relay's "31~0k3ax" (the tag keeps trains on different lines that share a
    // number from replacing each other) and the public feed's "20261230_101E_31" (a date, the line, then the number).
    // The number is what a rider reads or hears, as on the web (vehicleNumber in public/relay.mjs). The whole id stays
    // the key for every lookup (the fleet, the selection, following, links). A bus id is its fleet number already.
    var number: String { Self.plainNumber(id) }

    // The same cut for the places that hold only an id string (a saved ride, a link, a sighting): the part before the
    // first "~", then, when it starts with eight digits and an underscore, only what follows the last underscore.
    static func plainNumber(_ id: String) -> String {
        var number = id
        if let cut = number.firstIndex(of: "~") { number = String(number[..<cut]) }
        let bytes = Array(number.utf8)
        guard bytes.count > 9, bytes[8] == UInt8(ascii: "_"), bytes[..<8].allSatisfy({ $0 >= UInt8(ascii: "0") && $0 <= UInt8(ascii: "9") }),
              let last = bytes.lastIndex(of: UInt8(ascii: "_")), last > 8 else { return number }
        return String(decoding: bytes[(last + 1)...], as: UTF8.self)
    }

    var line: String { route.isEmpty ? guessedRoute : route }
    var isGuess: Bool { route.isEmpty && !guessedRoute.isEmpty }
    var tripToRequest: String? { route.isEmpty || trip.isEmpty ? nil : trip }

    // A fix dated after the phone's clock counts as just now, as on the web (vehicleReportTime).
    func age(at now: TimeInterval) -> Int? {
        guard !uncertain, reported > 0 else { return nil }
        return Int(max(0, now - min(reported, now)))
    }

    // The web calls a position old from 120 s (BAR_OLD_MS in public/display.mjs).
    static let oldAfter: TimeInterval = 120

    func positionState(at now: TimeInterval) -> PositionState {
        guard let seconds = age(at: now) else { return .unknown }
        return TimeInterval(seconds) >= Self.oldAfter ? .old : .current
    }

    func needsCaution(at now: TimeInterval) -> Bool { positionState(at: now) != .current }

    var crowding: String? {
        let labels: [String?] = [
            "Few riders", "Many seats available", "Few seats available", "Standing room only",
            "Very crowded", "Full", "Not accepting riders", nil, "Not boardable"
        ]
        guard let occupancy, labels.indices.contains(occupancy) else { return nil }
        return labels[occupancy]
    }

    // display.mjs: the relay's delay in whole minutes (delayMin), or nil when it gave none.
    var delayMinutes: Int? {
        guard let delay, abs(delay) < 86400 else { return nil }
        return Int(floor(delay / 60 + 0.5))
    }

    // display.mjs delayText: within a minute either way is on time.
    var delayText: String? {
        guard let minutes = delayMinutes else { return nil }
        if abs(minutes) <= 1 { return "On time" }
        return "\(abs(minutes)) min \(minutes < 0 ? "early" : "late")"
    }
}

struct Route: Codable, Equatable {
    let label: String
    let name: String
    let isRail: Bool
    let colorKey: String
    // For an alias row (BOUND for BOND, FREERIDE for FREE): the real route's id. Nil for every other route.
    var alias: String? = nil
    // The relay's short name ("MetroRide" for FMR). The search matches it; no badge is drawn with it.
    var shortName: String? = nil
}

struct Fleet: Codable, Equatable {
    let sequence: Int
    let sourceTime: TimeInterval
    let vehicles: [String: Vehicle]
    let routes: [String: Route]

    func age(at now: TimeInterval) -> Int? {
        guard sourceTime > 0, sourceTime <= now + 60 else { return nil }
        return Int(max(0, now - sourceTime))
    }

    func current(at now: TimeInterval) -> Bool { (age(at: now) ?? .max) <= 180 }
    func usable(at now: TimeInterval) -> Bool { (age(at: now) ?? .max) <= 600 }

    var inService: [Vehicle] { vehicles.values.filter { !$0.atGarage } }

    func route(_ id: String) -> Route {
        routes[id] ?? Route(label: id.isEmpty ? "?" : id, name: "", isRail: false, colorKey: id)
    }

    // An independent complete snapshot can arrive over HTTP or a new socket.
    // The feed time survives a relay restart that resets sequence numbers.
    func canReplace(_ shown: Fleet?) -> Bool {
        guard let shown else { return true }
        if sourceTime != shown.sourceTime { return sourceTime > shown.sourceTime }
        return sequence >= shown.sequence
    }
}

// One stop of a trip. `id` is the stop sequence. A stop with no time still belongs to the route line.
struct Arrival: Identifiable, Equatable {
    let id: Int
    let stop: String
    let time: TimeInterval?
    let predicted: Bool
    var stopId: String = ""
    var latitude: Double?
    var longitude: Double?
    // The timetable's own time and the feed's status word for this stop, kept apart from `time`, which is the
    // prediction when there is one. Rides and alerts compare the two.
    var scheduled: TimeInterval?
    var status: String = ""
    // The feed's predicted arrival and departure apart, which "Will I make my connection?" tells apart (Connection/).
    var predictedArrival: TimeInterval?
    var predictedDeparture: TimeInterval?
}

enum Frame {
    case snapshot(Fleet)        // the whole fleet
    case update(Fleet)          // the fleet after one revision's changes
    case tick(Int?)             // the relay is alive; carries the revision the relay is at
    case trip(String, [Arrival]?)
    case ignore                 // junk, or a kind this app does not know
}

enum FeedError: Error, Equatable {
    case invalid, wrongVersion, gap, tooLarge
    case malformed(snapshot: Bool)   // the supported schema, in a shape the app cannot read
}
