import Foundation

// Turns what the app knows about a followed vehicle into the Live Activity's state. Plain functions of the fleet's
// vehicle, the trip's stop rows, the rider and the clock, so the tests can run them with made-up data.
enum RideActivityFeed {
    static let arrivedGrace: TimeInterval = 60      // the activity ends this long after the rider's stop's time
    static let missingLimit: TimeInterval = 600     // and this long after its vehicle vanished from the feed
    static let removalDelay: TimeInterval = 120     // an ended card stays this long after the stop's time
    static let ownStopLimit: TimeInterval = 300     // with no answer: the rider's stop's last known time is this far past
    static let nextStopLimit: TimeInterval = 600    // and for only the vehicle's next stop, this far
    static let unknownTimeHold: TimeInterval = 1800 // a card with no time at all is left to iOS this long
    static let dismissalWindow: TimeInterval = 4 * 3600 - 60   // iOS removes an ended card within four hours at most

    static func state(vehicle: Vehicle?, rows: [Arrival]?, picked: Int?, locked: Int?, rider: GeoPoint?, onBus: Bool,
                      tripReceived: TimeInterval?, now: TimeInterval) -> RideActivityState {
        // The data is only as new as the older of the vehicle's own report and the trip answer.
        let vehicleTime = vehicle.flatMap { $0.age(at: now) }.map { now - TimeInterval($0) }
        let dataTime: TimeInterval? = {
            guard let vehicleTime else { return nil }
            return min(vehicleTime, tripReceived ?? vehicleTime)
        }()
        let reported = dataTime.map { Date(timeIntervalSince1970: $0) }
        guard vehicle != nil, let rows,
              let choice = RiderStop.choose(rows: rows, picked: picked, locked: locked, rider: rider, onBus: onBus, now: now)
        else { return RideActivityState(scheduled: nil, predicted: nil, reportedAt: reported, basis: .unavailable) }
        let row = choice.row
        let name = RideWords.shorten(row.stop, limit: RideWords.stopLimit)
        let away = RiderStop.stopsAway(rows: rows, target: row, now: now)
        let canceled = row.status.lowercased().contains("cancel")
        let scheduled = row.scheduled.map { Date(timeIntervalSince1970: $0) }
        if row.predicted, let time = row.time {
            return RideActivityState(scheduled: scheduled, predicted: Date(timeIntervalSince1970: time), reportedAt: reported,
                                     basis: .live, stopName: name, role: choice.role, stopsAway: away, canceled: canceled)
        }
        let timetable = scheduled ?? row.time.map { Date(timeIntervalSince1970: $0) }
        return RideActivityState(scheduled: timetable, predicted: nil, reportedAt: reported, basis: .scheduleOnly,
                                 stopName: name, role: choice.role, stopsAway: away, canceled: canceled)
    }

    // The same state, worked out from the light per-stop answer the app can fetch while the phone is locked. That
    // answer has times for this trip at the rider's stop but no vehicle position, so the stops-away count is dropped
    // rather than left to look current. nil when the answer does not have the trip: the old state then ages into
    // "Not updated" by itself.
    static func background(from observation: StopObservation?, tripId: String, previous: RideActivityState,
                           now: Date) -> RideActivityState? {
        guard let observation, observation.isFresh(at: now),
              let departure = observation.departures.first(where: { $0.tripId == tripId }) else { return nil }
        var next = previous
        next.reportedAt = observation.observedAt
        next.stopsAway = nil
        next.canceled = departure.canceled
        if let predicted = departure.predicted {
            next.predicted = predicted
            next.scheduled = departure.scheduled ?? previous.scheduled
            next.basis = .live
        } else {
            next.predicted = nil
            next.scheduled = departure.scheduled ?? previous.scheduled
            next.basis = .scheduleOnly
        }
        return next
    }

    // The state for the last update: the vehicle reached the rider's stop.
    static func arrived(_ state: RideActivityState, at time: Date?, now: Date) -> RideActivityState {
        var last = state
        let moment = time ?? state.predicted ?? state.scheduled ?? now
        last.arrivedAt = min(moment, now)
        last.stopsAway = nil
        return last
    }

    enum End: Equatable { case arrived, vehicleGone }

    // MARK: Ending without an answer

    // The clock alone: the last known time at the stop is long past and nothing has moved it later. The rider's own
    // stop ends as arrived after five minutes; the vehicle's next stop (which moves on) after ten. A late vehicle whose
    // prediction keeps moving later is never here, because each new answer replaces the time this reads.
    static func overdue(_ state: RideActivityState, now: Date) -> End? {
        guard let time = state.lastKnownTime else { return nil }
        let past = now.timeIntervalSince(time)
        if state.role == .next { return past > nextStopLimit ? .vehicleGone : nil }
        guard past > ownStopLimit else { return nil }
        return state.canceled ? .vehicleGone : .arrived
    }

    // True when the card's last report is older than the two minutes a report counts as current.
    static func looksOld(_ state: RideActivityState, now: Date) -> Bool {
        guard let reported = state.reportedAt else { return true }
        return now.timeIntervalSince(reported) > RideActivityState.freshSeconds
    }

    // What one look at the light feed means for the card.
    enum Poll: Equatable {
        case push(RideActivityState)                                  // a fresh answer: show it
        case arrived(RideActivityState, at: Date, after: TimeInterval) // the rider's stop was reached: last card, kept this long
        case tripEnded                                                // end without saying "Arrived"
        case wait                                                     // nothing new
    }

    static func afterPoll(observation: StopObservation?, tripId: String, previous: RideActivityState, now: Date) -> Poll {
        let fresh = background(from: observation, tripId: tripId, previous: previous, now: now)
        let current = fresh ?? previous                 // a fresh answer replaces the time the clock rules read
        let answered = observation?.isFresh(at: now) ?? false
        if let time = current.lastKnownTime {
            let past = now.timeIntervalSince(time)
            if current.role == .next {
                if past > nextStopLimit { return .tripEnded }
            } else if current.canceled {
                if past > ownStopLimit { return .tripEnded }
            } else if past > (answered ? arrivedGrace : ownStopLimit) {
                // A fresh answer that lists the trip, or no longer lists it, with the stop's time gone by: arrived.
                // With no answer at all, the last known time has to be longer past.
                return .arrived(current, at: time, after: max(0, removalDelay - past))
            }
        }
        if let fresh { return .push(fresh) }
        return .wait
    }

    // When iOS is to remove a card that the app ends without being able to update it again: two minutes after the stop's
    // time, within the four hours iOS allows; at once when that time has passed; a card with no time is left half an hour.
    enum Ending: Equatable { case immediately, at(Date) }

    static func ending(for state: RideActivityState, now: Date) -> Ending {
        guard let time = state.arrivedAt ?? state.lastKnownTime else { return .at(now.addingTimeInterval(unknownTimeHold)) }
        let removal = time.addingTimeInterval(removalDelay)
        if removal <= now { return .immediately }
        return .at(min(removal, now.addingTimeInterval(dismissalWindow)))
    }

    // The system reports a card as ended or as dismissed (removed by iOS or swiped off by the rider). Ending the card
    // itself so iOS removes it later reports "ended" too: that is not the rider dismissing it, and only its removal ends
    // the following. Any end of a card the app did not end itself does.
    enum CardEnd: Equatable { case ended, dismissed }

    static func endsFollowing(_ end: CardEnd, handedOff: Bool) -> Bool {
        handedOff ? end == .dismissed : true
    }

    // What to do with a card found when the app starts again. A card the app ended for iOS to remove is replaced by a new
    // one while its removal time is ahead; a card still running that is long past its stop is ended at once.
    enum Relaunch: Equatable { case keep, endNow, resume }

    static func relaunch(state: RideActivityState, handedOffUntil: Date?, now: Date) -> Relaunch {
        if let until = handedOffUntil { return now < until ? .resume : .endNow }
        return overdue(state, now: now) == nil ? .keep : .endNow
    }

    // `target` is the rider's own stop (picked or near them); nil while it is only the vehicle's next stop, which
    // never ends the activity because it moves on.
    static func finished(vehicle: Vehicle?, fleetKnown: Bool, missingSince: TimeInterval?, rows: [Arrival]?,
                         target: Int?, now: TimeInterval) -> End? {
        if let rows, let target, let row = rows.first(where: { $0.id == target }),
           let time = row.time, now > time + arrivedGrace { return .arrived }
        if fleetKnown, vehicle == nil, let missingSince, now - missingSince > missingLimit { return .vehicleGone }
        return nil
    }
}

// What the phone keeps about the followed Live Activity so a relaunch keeps the rider's stop: the activity's id, the stop
// they picked, the stop near them once locked, and whether they said they are on the bus. No position, no history. Erased
// when following ends. `removal` is set only while the app has ended the card itself for iOS to remove at that time.
struct FollowMemory: Codable, Equatable {
    var activityId: String
    var stopSequence: Int?
    var locked: Int?
    var onBus = false
    var removal: Date? = nil
}

enum FollowMemoryStore {
    static let key = "rides.following.v1"

    static func load(_ defaults: UserDefaults = .standard) -> FollowMemory? {
        guard let data = defaults.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(FollowMemory.self, from: data)
    }

    static func save(_ memory: FollowMemory, to defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(memory) { defaults.set(data, forKey: key) }
    }

    static func clear(_ defaults: UserDefaults = .standard) { defaults.removeObject(forKey: key) }
}
