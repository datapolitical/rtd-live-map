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

    var line: String { route.isEmpty ? guessedRoute : route }
    var isGuess: Bool { route.isEmpty && !guessedRoute.isEmpty }
    var tripToRequest: String? { route.isEmpty || trip.isEmpty ? nil : trip }

    func age(at now: TimeInterval) -> Int? {
        guard !uncertain, reported > 0, reported <= now + 60 else { return nil }
        return Int(max(0, now - reported))
    }

    func needsCaution(at now: TimeInterval) -> Bool {
        guard let seconds = age(at: now) else { return true }
        return seconds > 120
    }

    var crowding: String? {
        let labels: [String?] = [
            "Few riders", "Many seats available", "Few seats available", "Standing room only",
            "Very crowded", "Full", "Not accepting riders", nil, "Not boardable"
        ]
        guard let occupancy, labels.indices.contains(occupancy) else { return nil }
        return labels[occupancy]
    }

    var delayText: String? {
        guard let delay, abs(delay) < 86400 else { return nil }
        let minutes = Int(floor(delay / 60 + 0.5))
        if minutes == 0 { return "On time" }
        return "\(abs(minutes)) min \(minutes < 0 ? "early" : "late")"
    }
}

struct Route: Codable, Equatable {
    let label: String
    let name: String
    let isRail: Bool
    let colorKey: String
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

struct Arrival: Identifiable, Equatable {
    let id: Int
    let stop: String
    let time: TimeInterval
    let predicted: Bool
}

enum Frame {
    case fleet(Fleet)
    case tick
    case trip(String, [Arrival]?)
    case ignore
}

enum FeedError: Error, Equatable {
    case invalid, wrongVersion, gap, tooLarge
}
