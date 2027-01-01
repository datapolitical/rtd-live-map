import Foundation

// The trip planner's request and answer (the contract with the relay), as plain values, and how a reply is read. The
// request carries two points, a time and a count. It never carries an event title, an address or an identifier.

struct MeetingPlanRequest: Codable, Equatable {
    var v = 1
    var from: MeetingPoint
    var to: MeetingPoint
    var arriveBy: Bool
    var time: Int
    var n = 3

    // Points rounded to four decimals, the time in whole seconds.
    static func make(from: MeetingPoint, to: MeetingPoint, arriveBy: Bool, time: Date) -> MeetingPlanRequest {
        MeetingPlanRequest(v: 1, from: from.rounded, to: to.rounded, arriveBy: arriveBy,
                           time: Int(time.timeIntervalSince1970.rounded()), n: 3)
    }
}

struct MeetingStopPoint: Codable, Equatable {
    var name: String
    var lat: Double
    var lon: Double
    var stop: String?

    var point: MeetingPoint { MeetingPoint(lat: lat, lon: lon) }

    init(name: String, lat: Double, lon: Double, stop: String? = nil) {
        self.name = name
        self.lat = lat
        self.lon = lon
        self.stop = stop
    }

    private enum CodingKeys: String, CodingKey { case name, lat, lon, stop }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        name = try values.decodeIfPresent(String.self, forKey: .name) ?? ""
        lat = try values.decode(Double.self, forKey: .lat)
        lon = try values.decode(Double.self, forKey: .lon)
        stop = try values.decodeIfPresent(String.self, forKey: .stop)
    }
}

struct MeetingLeg: Codable, Equatable {
    var mode: String
    var start: Double
    var end: Double
    var live: Bool
    var meters: Double
    var route: String?
    var trip: String?
    var serviceDate: String?
    var from: MeetingStopPoint
    var to: MeetingStopPoint

    init(mode: String, start: Double, end: Double, live: Bool = false, meters: Double = 0, route: String? = nil,
         trip: String? = nil, serviceDate: String? = nil, from: MeetingStopPoint, to: MeetingStopPoint) {
        self.mode = mode
        self.start = start
        self.end = end
        self.live = live
        self.meters = meters
        self.route = route
        self.trip = trip
        self.serviceDate = serviceDate
        self.from = from
        self.to = to
    }

    private enum CodingKeys: String, CodingKey { case mode, start, end, live, meters, route, trip, serviceDate, from, to }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        mode = try values.decode(String.self, forKey: .mode)
        start = try values.decode(Double.self, forKey: .start)
        end = try values.decode(Double.self, forKey: .end)
        live = try values.decodeIfPresent(Bool.self, forKey: .live) ?? false
        meters = try values.decodeIfPresent(Double.self, forKey: .meters) ?? 0
        route = try values.decodeIfPresent(String.self, forKey: .route)
        trip = try values.decodeIfPresent(String.self, forKey: .trip)
        serviceDate = try values.decodeIfPresent(String.self, forKey: .serviceDate)
        from = try values.decode(MeetingStopPoint.self, forKey: .from)
        to = try values.decode(MeetingStopPoint.self, forKey: .to)
    }

    var isTransit: Bool { mode.uppercased() != "WALK" }
    var isRail: Bool { ["RAIL", "TRAM", "SUBWAY", "LIGHT_RAIL"].contains(mode.uppercased()) }
}

struct MeetingTrip: Codable, Equatable {
    var start: Double
    var end: Double
    var duration: Double
    var walkMeters: Double
    var legs: [MeetingLeg]

    init(start: Double, end: Double, duration: Double? = nil, walkMeters: Double? = nil, legs: [MeetingLeg]) {
        self.start = start
        self.end = end
        self.duration = duration ?? (end - start)
        self.walkMeters = walkMeters ?? legs.filter { !$0.isTransit }.reduce(0) { $0 + $1.meters }
        self.legs = legs
    }

    private enum CodingKeys: String, CodingKey { case start, end, duration, walkMeters, legs }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let start = try values.decode(Double.self, forKey: .start)
        let end = try values.decode(Double.self, forKey: .end)
        let legs = try values.decode([MeetingLeg].self, forKey: .legs)
        self.init(start: start, end: end, duration: try values.decodeIfPresent(Double.self, forKey: .duration),
                  walkMeters: try values.decodeIfPresent(Double.self, forKey: .walkMeters), legs: legs)
    }

    var transitLegs: [MeetingLeg] { legs.filter { $0.isTransit } }
    var firstTransit: MeetingLeg? { legs.first { $0.isTransit } }
    var isWalkOnly: Bool { !legs.isEmpty && transitLegs.isEmpty }
    // Changes between vehicles: one vehicle is no transfer.
    var transfers: Int { max(0, transitLegs.count - 1) }
    var startDate: Date { Date(timeIntervalSince1970: start) }
    var endDate: Date { Date(timeIntervalSince1970: end) }
}

struct MeetingPlanAnswer: Codable, Equatable {
    var v: Int
    var at: Double
    var trips: [MeetingTrip]

    init(v: Int = 1, at: Double = 0, trips: [MeetingTrip]) {
        self.v = v
        self.at = at
        self.trips = trips
    }

    private enum CodingKeys: String, CodingKey { case v, at, trips }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        v = try values.decode(Int.self, forKey: .v)
        at = try values.decodeIfPresent(Double.self, forKey: .at) ?? 0
        trips = try values.decodeIfPresent([MeetingTrip].self, forKey: .trips) ?? []
    }
}

enum MeetingPlanFailure: Error, Equatable {
    case badRequest
    case method
    case outsideArea
    case busy(retryAfter: Double?)
    case unavailable
}

enum MeetingPlanReply {
    // What the relay said, as an answer or the reason there is none. A 404, an answer that is not JSON, a version this app
    // does not know or anything unexpected means the planner is not there: unavailable.
    static func interpret(status: Int, body: Data, retryAfterHeader: String?) -> Result<MeetingPlanAnswer, MeetingPlanFailure> {
        guard let object = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] else { return .failure(.unavailable) }
        if let code = object["error"] as? String {
            switch code {
            case "bad-request": return .failure(.badRequest)
            case "method": return .failure(.method)
            case "outside-area": return .failure(.outsideArea)
            case "busy": return .failure(.busy(retryAfter: number(object["retryAfter"]) ?? retryAfterHeader.flatMap { Double($0) }))
            default: return .failure(.unavailable)
            }
        }
        if status == 200 {
            guard let answer = try? JSONDecoder().decode(MeetingPlanAnswer.self, from: body), answer.v == 1 else {
                return .failure(.unavailable)
            }
            return .success(answer)
        }
        switch status {
        case 400: return .failure(.badRequest)
        case 405: return .failure(.method)
        case 422: return .failure(.outsideArea)
        case 429: return .failure(.busy(retryAfter: retryAfterHeader.flatMap { Double($0) }))
        default: return .failure(.unavailable)
        }
    }

    private static func number(_ value: Any?) -> Double? {
        if let double = value as? Double { return double }
        if let int = value as? Int { return Double(int) }
        if let number = value as? NSNumber { return number.doubleValue }
        return nil
    }
}
