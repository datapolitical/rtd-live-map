import Foundation

// Turns what the app knows about a followed vehicle into the Live Activity's state. Plain functions of the fleet's
// vehicle, the trip's stop rows and the clock, so the tests can run them with made-up data.
enum RideActivityFeed {
    static let arrivedGrace: TimeInterval = 120     // the activity ends this long after the stop's time
    static let missingLimit: TimeInterval = 600     // and this long after its vehicle vanished from the feed

    // The row the countdown is for: the chosen stop, or the next one the vehicle has not reached.
    static func targetRow(rows: [Arrival], stopSequence: Int?, now: TimeInterval) -> Arrival? {
        if let stopSequence { return rows.first { $0.id == stopSequence } }
        return rows.upcoming(at: now).first
    }

    static func state(vehicle: Vehicle?, rows: [Arrival]?, stopSequence: Int?,
                      tripReceived: TimeInterval?, now: TimeInterval) -> RideActivityState {
        // The data is only as new as the older of the vehicle's own report and the trip answer.
        let vehicleTime = vehicle.flatMap { $0.age(at: now) }.map { now - TimeInterval($0) }
        let dataTime: TimeInterval? = {
            guard let vehicleTime else { return nil }
            return min(vehicleTime, tripReceived ?? vehicleTime)
        }()
        let reported = dataTime.map { Date(timeIntervalSince1970: $0) }
        guard vehicle != nil, let rows, let row = targetRow(rows: rows, stopSequence: stopSequence, now: now) else {
            return RideActivityState(scheduled: nil, predicted: nil, reportedAt: reported, basis: .unavailable)
        }
        let nextStop = stopSequence == nil ? row.stop : nil
        let canceled = row.status.lowercased().contains("cancel")
        let scheduled = row.scheduled.map { Date(timeIntervalSince1970: $0) }
        if row.predicted, let time = row.time {
            return RideActivityState(scheduled: scheduled, predicted: Date(timeIntervalSince1970: time),
                                     reportedAt: reported, basis: .live, nextStop: nextStop, canceled: canceled)
        }
        let timetable = scheduled ?? row.time.map { Date(timeIntervalSince1970: $0) }
        return RideActivityState(scheduled: timetable, predicted: nil, reportedAt: reported, basis: .scheduleOnly,
                                 nextStop: nextStop, canceled: canceled)
    }

    enum End: Equatable { case arrived, vehicleGone }

    static func finished(vehicle: Vehicle?, fleetKnown: Bool, missingSince: TimeInterval?, rows: [Arrival]?,
                         stopSequence: Int?, now: TimeInterval) -> End? {
        if let rows, let stopSequence, let row = rows.first(where: { $0.id == stopSequence }),
           let time = row.time, now > time + arrivedGrace { return .arrived }
        if fleetKnown, vehicle == nil, let missingSince, now - missingSince > missingLimit { return .vehicleGone }
        return nil
    }
}
