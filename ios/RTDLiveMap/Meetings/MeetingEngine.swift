import Foundation

// The decisions strung together: read the calendar, choose the event, find its place, ask for a trip, keep the answer and
// set the alert. The calendar, the place search, the planner, the phone's position, the clock, the storage and the
// notifications are all behind small protocols, so the tests and the sample gallery run without any permission.

protocol MeetingCalendarSource {
    func access() -> MeetingAccess
    func requestAccess() async -> Bool
    func calendars() -> [MeetingCalendarInfo]
    func events(from: Date, to: Date) -> [MeetingEvent]
}

protocol MeetingPlaceFinding {
    func find(_ text: String) async -> [MeetingFoundPlace]
}

protocol MeetingPlanning {
    func plan(_ request: MeetingPlanRequest) async -> Result<MeetingPlanAnswer, MeetingPlanFailure>
}

protocol MeetingLocating {
    // Where the phone is, or nil when it cannot say. A position older than maxAge seconds is not used.
    func current(maxAge: TimeInterval) async -> MeetingPoint?
}

protocol MeetingAlerting {
    func schedule(at: Date, text: MeetingAlertText, eventKey: String) async
    func cancel() async
}

struct MeetingOutcome: Equatable {
    var access = MeetingAccess.undecided
    var enabled = false
    var next: MeetingNextEvent?
    var shown: MeetingShown?
    var missing: [MeetingMissing] = []
    var here = false                  // the rider is already at the place
    var asked = false                 // the planner was asked in this run
    var retryUntil: Date?
}

final class MeetingEngine {
    let calendar: MeetingCalendarSource
    let finder: MeetingPlaceFinding
    let planner: MeetingPlanning
    let locator: MeetingLocating
    let alerts: MeetingAlerting
    let store: MeetingStoring
    let now: () -> Date
    let words: MeetingWords

    static let nearMeters = 300.0
    static let lookupRetry: TimeInterval = 900

    private let gate = NSLock()
    private var running = false
    private var resolved = [String: MeetingFoundPlace]()     // memory only: places found for events this run of the app
    private var failedLookups = [String: Date]()

    init(calendar: MeetingCalendarSource, finder: MeetingPlaceFinding, planner: MeetingPlanning, locator: MeetingLocating,
         alerts: MeetingAlerting, store: MeetingStoring, now: @escaping () -> Date = { Date() }, words: MeetingWords = MeetingWords()) {
        self.calendar = calendar
        self.finder = finder
        self.planner = planner
        self.locator = locator
        self.alerts = alerts
        self.store = store
        self.now = now
        self.words = words
    }

    private func enter() -> Bool { gate.meetingLocked { if running { return false }; running = true; return true } }
    private func leave() { gate.meetingLocked { running = false } }

    // One pass. Two passes never overlap: the second returns what the store holds.
    func run(_ reason: MeetingRefreshReason) async -> MeetingOutcome {
        guard enter() else { return await snapshot() }
        defer { leave() }
        return await work(reason)
    }

    private func snapshot() async -> MeetingOutcome {
        var out = MeetingOutcome()
        out.enabled = store.settings.enabled
        out.access = calendar.access()
        if let record = store.record { out.shown = MeetingShown(record: record, title: nil, placeName: nil) }
        return out
    }

    private func work(_ reason: MeetingRefreshReason) async -> MeetingOutcome {
        let stamp = now()
        var out = MeetingOutcome()
        let settings = store.settings
        out.enabled = settings.enabled
        guard settings.enabled else { return out }
        out.access = calendar.access()
        guard out.access == .granted else { return out }
        store.prune(now: stamp)
        out.retryUntil = store.retryUntil

        // 1. The event and its place.
        let events = calendar.events(from: stamp, to: stamp.addingTimeInterval(MeetingPicker.horizon))
        let candidates = MeetingPicker.candidates(events, now: stamp, settings: settings, dismissed: store.dismissed)
        var chosen: (event: MeetingEvent, place: MeetingFoundPlace)?
        var missing = [MeetingMissing]()
        for event in candidates.prefix(MeetingPicker.maxLookups) {
            if let point = event.point, point.isValid {
                chosen = (event, MeetingFoundPlace(name: Self.firstLine(event.locationText), point: point))
                break
            }
            if let known = resolved[event.key] { chosen = (event, known); break }
            if let record = store.record, record.eventKey == event.key {
                let place = MeetingFoundPlace(name: Self.firstLine(event.locationText), point: record.destination)
                resolved[event.key] = place
                chosen = (event, place)
                break
            }
            guard let query = MeetingPlaceText.query(event.locationText) else { continue }
            if let failed = failedLookups[event.key], stamp.timeIntervalSince(failed) >= 0, stamp.timeIntervalSince(failed) < Self.lookupRetry {
                missing.append(MeetingMissing(key: event.key, title: event.title, start: event.start))
                continue
            }
            if let place = MeetingPlaceChoice.confident(await finder.find(query)) {
                resolved[event.key] = place
                failedLookups[event.key] = nil
                chosen = (event, place)
                break
            }
            failedLookups[event.key] = stamp
            missing.append(MeetingMissing(key: event.key, title: event.title, start: event.start))
        }
        out.missing = missing

        guard let chosen else {
            await clearPlan()
            return out
        }
        let event = chosen.event
        let destination = chosen.place.point
        out.next = MeetingNextEvent(key: event.key, title: event.title, start: event.start, placeName: chosen.place.name)

        // The kept plan belongs to another event (this one moved, or the old one is over): drop it and its alert.
        var record = store.record
        if let kept = record, kept.eventKey != event.key {
            await clearPlan()
            record = nil
        }

        // 2. Where the rider is.
        guard let here = await locator.current(maxAge: reason == .opened || reason == .enabled ? 120 : 1200) else {
            out.shown = record.map { MeetingShown(record: $0, title: event.title, placeName: chosen.place.name) }
            return out
        }
        if here.meters(to: destination) <= Self.nearMeters {
            await clearPlan()
            out.here = true
            return out
        }

        // 3. Whether to ask.
        let why = MeetingRefreshRule.decide(now: stamp, reason: reason, eventKey: event.key, eventStart: event.start, record: record,
                                            lastCycle: store.lastCycle, retryUntil: store.retryUntil, location: here)
        guard why != nil else {
            out.shown = record.map { MeetingShown(record: $0, title: event.title, placeName: chosen.place.name) }
            return out
        }
        store.lastCycle = stamp
        out.asked = true

        // 4. Ask: arrive 5 minutes early; if nothing does, the soonest trip from now.
        var fresh: MeetingPlanRecord?
        var failure: MeetingPlanFailure?
        let arrive = event.start.addingTimeInterval(-MeetingTripChoice.arriveEarly)
        switch await planner.plan(.make(from: here, to: destination, arriveBy: true, time: arrive)) {
        case .failure(let problem):
            failure = problem
        case .success(let answer):
            if let trip = MeetingTripChoice.bestArrival(answer.trips, eventStart: event.start, now: stamp) {
                fresh = Self.record(for: event, destination: destination, kind: trip.isWalkOnly ? .walk : .onTime, trip: trip, at: now(), lateBy: nil)
            } else {
                switch await planner.plan(.make(from: here, to: destination, arriveBy: false, time: stamp)) {
                case .failure(let problem):
                    failure = problem
                case .success(let later):
                    if let trip = MeetingTripChoice.earliest(later.trips, now: stamp) {
                        fresh = Self.record(for: event, destination: destination, kind: .late, trip: trip, at: now(), lateBy: MeetingTripChoice.lateBy(trip, eventStart: event.start))
                    } else {
                        fresh = Self.record(for: event, destination: destination, kind: .noTrip, trip: nil, at: now(), lateBy: nil)
                    }
                }
            }
        }

        if let failure {
            switch failure {
            case .busy(let wait):
                let seconds = min(max(wait ?? MeetingRefreshRule.floor, 1), MeetingRefreshRule.longestWait)
                store.retryUntil = now().addingTimeInterval(seconds)
                out.retryUntil = store.retryUntil
            case .outsideArea:
                fresh = Self.record(for: event, destination: destination, kind: .outsideArea, trip: nil, at: now(), lateBy: nil)
            case .badRequest, .method, .unavailable:
                break
            }
            // The last good answer for this event stays, with its own time, and the banner says how old it is.
            if fresh == nil {
                if let kept = record, kept.hasTrip {
                    out.shown = MeetingShown(record: kept, title: event.title, placeName: chosen.place.name)
                    return out
                }
                fresh = Self.record(for: event, destination: destination, kind: .unavailable, trip: nil, at: now(), lateBy: nil)
            }
        }

        // 5. Keep it and set the alert.
        guard let fresh, store.settings.enabled else { return out }       // switched off while this was running: keep nothing
        store.record = fresh
        store.retryUntil = failure == nil ? nil : store.retryUntil
        let shown = MeetingShown(record: fresh, title: event.title, placeName: chosen.place.name)
        out.shown = shown
        await setAlert(for: shown, settings: settings)
        return out
    }

    // The alert follows the plan: replaced when it changes, removed when there is no trip.
    // The same, after the lead time or the names setting changed.
    func refreshAlert(_ shown: MeetingShown) async {
        guard store.settings.enabled, store.record?.eventKey == shown.record.eventKey else { return }
        await setAlert(for: shown, settings: store.settings)
    }

    private func setAlert(for shown: MeetingShown, settings: MeetingSettings) async {
        let stamp = now()
        switch MeetingAlertDecision.decide(now: stamp, record: shown.record, leadMinutes: settings.leadMinutes, mark: store.alertMark) {
        case .schedule(let at, let leave):
            let text = words.alert(shown, showNames: settings.showNames, now: stamp)
            await alerts.schedule(at: at, text: text, eventKey: shown.record.eventKey)
            store.alertMark = MeetingAlertMark(eventKey: shown.record.eventKey, leave: leave.timeIntervalSince1970, fireAt: at.timeIntervalSince1970)
        case .cancel:
            if store.alertMark != nil { await alerts.cancel() }
            store.alertMark = nil
        case .keep:
            break
        }
    }

    // Forget the kept plan and its alert.
    func clearPlan() async {
        let had = store.record != nil || store.alertMark != nil
        store.record = nil
        store.alertMark = nil
        if had { await alerts.cancel() }
    }

    // The rider closed the banner for this event: no banner, no alert.
    func dismiss(eventKey: String) async {
        var closed = store.dismissed
        closed.insert(eventKey)
        store.dismissed = closed
        if store.record?.eventKey == eventKey { await clearPlan() }
    }

    // The switch went off: nothing stays on the phone.
    func shutDown() async {
        await alerts.cancel()
        store.erase()
        resolved = [:]
        failedLookups = [:]
    }

    private static func record(for event: MeetingEvent, destination: MeetingPoint, kind: MeetingPlanKind, trip: MeetingTrip?, at: Date, lateBy: Double?) -> MeetingPlanRecord {
        MeetingPlanRecord(eventId: event.id, eventStart: event.start, destination: destination, kind: kind, trip: trip, receivedAt: at, lateBy: lateBy)
    }

    static func firstLine(_ text: String) -> String {
        text.split(whereSeparator: { $0.isNewline }).first.map { String($0).trimmingCharacters(in: .whitespaces) } ?? ""
    }
}

extension NSLock {
    func meetingLocked<T>(_ body: () throws -> T) rethrows -> T {
        lock()
        defer { unlock() }
        return try body()
    }
}
