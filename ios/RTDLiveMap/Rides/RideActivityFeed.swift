import Foundation

// Turns what the app knows about a followed vehicle into the Live Activity's state. Plain functions of the fleet's
// vehicle, the trip's stop rows, the rider and the clock, so the tests can run them with made-up data.
enum RideActivityFeed {
    static let arrivedGrace: TimeInterval = 60      // the activity ends this long after the rider's stop's time
    static let missingLimit: TimeInterval = 600     // and this long after its vehicle vanished from the feed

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
