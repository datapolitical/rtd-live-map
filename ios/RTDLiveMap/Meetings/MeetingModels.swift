import Foundation

// Calendar trips: the plain values. Nothing in this file reads the calendar, the network, the clock or the screen, so the
// decisions built on them run in the unit tests without a permission.

struct MeetingPoint: Codable, Equatable, Hashable {
    var lat: Double
    var lon: Double

    var isValid: Bool {
        lat.isFinite && lon.isFinite && abs(lat) <= 90 && abs(lon) <= 180 && !(lat == 0 && lon == 0)
    }

    // Four decimals, about 11 metres: all the planner is ever sent.
    var rounded: MeetingPoint { MeetingPoint(lat: Self.round4(lat), lon: Self.round4(lon)) }

    static func round4(_ value: Double) -> Double { (value * 10_000).rounded() / 10_000 }

    // Metres along the ground (haversine).
    func meters(to other: MeetingPoint) -> Double {
        let radius = 6_371_000.0
        let toRadians = Double.pi / 180
        let dLat = (other.lat - lat) * toRadians
        let dLon = (other.lon - lon) * toRadians
        let a = sin(dLat / 2) * sin(dLat / 2) + cos(lat * toRadians) * cos(other.lat * toRadians) * sin(dLon / 2) * sin(dLon / 2)
        return 2 * radius * asin(min(1, a.squareRoot()))
    }
}

// One calendar event as the phone's calendar gives it. The title and the place text stay in memory; only the id, the
// start, the coordinates and the chosen trip are ever kept (MeetingPlanRecord).
struct MeetingEvent: Equatable {
    var id: String
    var title: String
    var start: Date
    var end: Date
    var allDay = false
    var canceled = false
    var declined = false                 // the person who owns this phone said no
    var calendarId = ""
    var locationText = ""
    var point: MeetingPoint?             // the event's own coordinates, when the calendar has them
    var onlineOnly = false               // a video link and no street place

    var key: String { Self.key(id: id, start: start) }

    // A repeating event keeps one id for every day, so the start is part of the key.
    static func key(id: String, start: Date) -> String { "\(id)@\(Int(start.timeIntervalSince1970))" }

    // The start inside a key, or nil for a key this app did not make.
    static func start(ofKey key: String) -> Date? {
        guard let at = key.lastIndex(of: "@"), let seconds = Double(key[key.index(after: at)...]) else { return nil }
        return Date(timeIntervalSince1970: seconds)
    }
}

struct MeetingCalendarInfo: Equatable, Identifiable {
    var id: String
    var title: String
    var colorHex: String
}

enum MeetingAccess: Equatable {
    case undecided, granted, refused
}

struct MeetingSettings: Codable, Equatable {
    var enabled = false
    var excludedCalendars: [String] = []     // calendars the rider turned off: a calendar added later is included
    var leadMinutes = 5                      // the alert comes this long before the time to leave
    var showNames = false                    // the event's title and place in the alert text

    static let leadChoices = [0, 2, 5, 10, 15, 20, 30]

    init() {}

    private enum CodingKeys: String, CodingKey { case enabled, excludedCalendars, leadMinutes, showNames }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try values.decodeIfPresent(Bool.self, forKey: .enabled) ?? false
        excludedCalendars = try values.decodeIfPresent([String].self, forKey: .excludedCalendars) ?? []
        leadMinutes = try values.decodeIfPresent(Int.self, forKey: .leadMinutes) ?? 5
        showNames = try values.decodeIfPresent(Bool.self, forKey: .showNames) ?? false
    }
}

// What the banner is about. Only a plan with a trip has a time to leave.
enum MeetingPlanKind: String, Codable, Equatable {
    case onTime          // a trip that gets there 5 minutes before the start
    case late            // nothing gets there in time: the soonest trip, and how late it is
    case walk            // walking alone is the answer
    case noTrip          // the planner found nothing
    case outsideArea     // the place is outside the planner's area
    case unavailable     // the planner did not answer
}

// What is kept on the phone while the feature is on, and nothing else about the event: the id and start (the key), the
// coordinates of the place and the chosen trip. The title, the place's words and the rider's own position are not here.
struct MeetingPlanRecord: Codable, Equatable {
    var eventId: String
    var eventStart: Date
    var destination: MeetingPoint
    var kind: MeetingPlanKind
    var trip: MeetingTrip?
    var receivedAt: Date                 // when the phone got this answer
    var lateBy: Double?                  // seconds after the start that the trip gets there (kind late)

    var eventKey: String { MeetingEvent.key(id: eventId, start: eventStart) }
    var hasTrip: Bool { trip != nil && (kind == .onTime || kind == .late || kind == .walk) }
    var leave: Date? { trip.map { Date(timeIntervalSince1970: $0.start) } }
}

// What the map screen shows: the kept plan, with the title and place words the calendar gave this time (memory only).
struct MeetingShown: Equatable {
    var record: MeetingPlanRecord
    var title: String?
    var placeName: String?
}

struct MeetingNextEvent: Equatable {
    var key: String
    var title: String
    var start: Date
    var placeName: String
}

// An event with a place the app could not find, listed on the Calendar trips screen.
struct MeetingMissing: Equatable, Identifiable {
    var key: String
    var title: String
    var start: Date
    var id: String { key }
}

// What an alert was last scheduled for, so a new plan replaces it and an alert already due is not sent twice.
struct MeetingAlertMark: Codable, Equatable {
    var eventKey: String
    var leave: Double
    var fireAt: Double
}
