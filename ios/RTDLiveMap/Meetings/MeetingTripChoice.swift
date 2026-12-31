import Foundation

// Which of the planner's trips to show.
enum MeetingTripChoice {
    static let arriveEarly: TimeInterval = 300      // get there 5 minutes before the start
    static let tieWindow: TimeInterval = 180        // trips this close in time are a tie
    static let stale: TimeInterval = 60             // a trip that left more than a minute ago is no use

    // Of the trips that arrive in time, the one that leaves latest. Within 3 minutes of that, fewer transfers, then less walking.
    static func bestArrival(_ trips: [MeetingTrip], eventStart: Date, now: Date) -> MeetingTrip? {
        let latestArrival = eventStart.timeIntervalSince1970 - arriveEarly
        let fits = trips.filter { $0.end <= latestArrival && $0.start >= now.timeIntervalSince1970 - stale }
        guard let latest = fits.map({ $0.start }).max() else { return nil }
        let pool = fits.filter { $0.start >= latest - tieWindow }
        return pool.sorted(by: tidier(then: { $0.start > $1.start })).first
    }

    // When nothing gets there in time: the trip that gets there soonest, tie-broken the same way.
    static func earliest(_ trips: [MeetingTrip], now: Date) -> MeetingTrip? {
        let usable = trips.filter { $0.start >= now.timeIntervalSince1970 - stale }
        guard let soonest = usable.map({ $0.end }).min() else { return nil }
        let pool = usable.filter { $0.end <= soonest + tieWindow }
        return pool.sorted(by: tidier(then: { $0.end < $1.end })).first
    }

    private static func tidier(then last: @escaping (MeetingTrip, MeetingTrip) -> Bool) -> (MeetingTrip, MeetingTrip) -> Bool {
        return { a, b in
            if a.transfers != b.transfers { return a.transfers < b.transfers }
            if a.walkMeters != b.walkMeters { return a.walkMeters < b.walkMeters }
            return last(a, b)
        }
    }

    // How many seconds after the start the trip gets there (negative: before the start).
    static func lateBy(_ trip: MeetingTrip, eventStart: Date) -> Double {
        trip.end - eventStart.timeIntervalSince1970
    }
}
