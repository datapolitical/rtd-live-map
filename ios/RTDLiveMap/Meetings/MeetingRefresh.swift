import Foundation

// When to ask the planner again, whether the map may move by itself, where it goes, and when the alert is sent.

enum MeetingRefreshReason: Equatable {
    case opened          // the app came to the front
    case timer           // the app's own clock while it is running
    case background      // the system's app-refresh task
    case wake            // a background location wake-up
    case enabled         // the switch was just turned on
    case calendarChanged // the calendar says something changed
}

enum MeetingAskWhy: Equatable {
    case firstPlan, eventChanged, forced, moved, periodic
}

enum MeetingRefreshRule {
    static let floor: TimeInterval = 60               // never more than once a minute
    static let lastWindow: TimeInterval = 90 * 60     // in the last 90 minutes ...
    static let periodic: TimeInterval = 300           // ... about every 5 minutes
    static let movedMeters = 500.0                    // the rider went this far from where the trip was planned
    static let longestWait: TimeInterval = 900

    // Nil means "not now". `record` is the last answer for the same event, if there is one.
    static func decide(now: Date, reason: MeetingRefreshReason, eventKey: String, eventStart: Date, record: MeetingPlanRecord?,
                       lastCycle: Date?, retryUntil: Date?, location: MeetingPoint) -> MeetingAskWhy? {
        if let retryUntil, now < retryUntil { return nil }
        if let lastCycle {
            let since = now.timeIntervalSince(lastCycle)
            if since >= 0 && since < floor { return nil }
        }
        guard let record else { return .firstPlan }
        if record.eventKey != eventKey { return .eventChanged }
        switch reason {
        case .opened, .background, .wake, .enabled, .calendarChanged: return .forced
        case .timer: break
        }
        if let origin = record.trip?.legs.first?.from.point, origin.isValid, location.meters(to: origin) > movedMeters {
            let before = record.leave.map { now < $0 } ?? true
            if before { return .moved }
        }
        if eventStart.timeIntervalSince(now) <= lastWindow {
            let last = max(record.receivedAt, lastCycle ?? record.receivedAt)
            let since = now.timeIntervalSince(last)
            if since >= periodic || since < 0 { return .periodic }
        }
        return nil
    }

    // When to ask the system for the next background refresh. The system decides the real time.
    static func nextBackground(now: Date, eventStart: Date?) -> Date {
        guard let eventStart else { return now.addingTimeInterval(2 * 3600) }
        let away = eventStart.timeIntervalSince(now)
        if away <= 3 * 3600 { return now.addingTimeInterval(15 * 60) }
        return now.addingTimeInterval(3600)
    }
}

struct MeetingOpenContext: Equatable {
    var followingBus = false
    var followingConnection = false
    var somethingOpen = false       // a card, a stop or a banner of the rides feature is already up
    var touched = false             // the rider has touched the map since opening the app
}

enum MeetingOpenRule {
    static let window: TimeInterval = 45 * 60
    static let freshFor: TimeInterval = 15 * 60

    // The map goes to the bus or stop by itself once per event, shortly before leaving, and only on a quiet map.
    static func mayMove(now: Date, record: MeetingPlanRecord?, alreadyOpened: Set<String>, context: MeetingOpenContext) -> Bool {
        guard let record, record.hasTrip, let leave = record.leave else { return false }
        guard !alreadyOpened.contains(record.eventKey) else { return false }
        guard now < record.eventStart else { return false }
        guard abs(leave.timeIntervalSince(now)) <= window else { return false }
        let age = now.timeIntervalSince(record.receivedAt)
        guard age >= 0 && age <= freshFor else { return false }
        return !(context.followingBus || context.followingConnection || context.somethingOpen || context.touched)
    }
}

enum MeetingTarget: Equatable {
    case vehicle(String)
    case stop(number: String, point: MeetingPoint)
    case point(MeetingPoint)
}

enum MeetingTargetPick {
    // "RTD:116039984" and "116039984" are the same trip.
    static func normalized(_ trip: String) -> String { trip.split(separator: ":").last.map(String.init) ?? trip }

    // The bus itself when its trip is on the map now (`vehicleTrips` is vehicle id to trip id), else the boarding stop.
    static func target(for record: MeetingPlanRecord, vehicleTrips: [String: String]) -> MeetingTarget {
        guard let leg = record.trip?.firstTransit else { return .point(record.destination) }
        if let trip = leg.trip, !trip.isEmpty {
            let wanted = normalized(trip)
            if let vehicle = vehicleTrips.filter({ normalized($0.value) == wanted }).keys.sorted().first { return .vehicle(vehicle) }
        }
        if let stop = leg.from.stop, !stop.isEmpty { return .stop(number: stop, point: leg.from.point) }
        return .point(leg.from.point)
    }
}

enum MeetingAlertAction: Equatable {
    case schedule(at: Date, leave: Date)
    case cancel
    case keep
}

enum MeetingAlertDecision {
    static let slip: TimeInterval = 300

    // Only a trip that gets there in time has an alert. It is replaced when the plan changes, and one already sent is not sent again.
    static func decide(now: Date, record: MeetingPlanRecord?, leadMinutes: Int, mark: MeetingAlertMark?) -> MeetingAlertAction {
        guard let record, record.kind == .onTime || record.kind == .walk, let leave = record.leave, leave > now else { return .cancel }
        let fire = leave.addingTimeInterval(-Double(max(0, leadMinutes)) * 60)
        if fire > now.addingTimeInterval(1) { return .schedule(at: fire, leave: leave) }
        if let mark, mark.eventKey == record.eventKey, mark.fireAt <= now.timeIntervalSince1970,
           abs(mark.leave - leave.timeIntervalSince1970) < slip {
            return .keep
        }
        return .schedule(at: now.addingTimeInterval(2), leave: leave)
    }
}
