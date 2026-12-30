import Foundation

// Which stop a followed vehicle's Live Activity counts down to: the rider's own stop, not just the vehicle's next one.
//   1. the stop the rider picked on the vehicle's card (a stop picked later replaces any other choice);
//   2. else the stop closest to the rider that this trip has not reached yet, when the rider is within walking
//      distance of it (the same 400 m the map uses for "near you"), and has not said they are already on the bus;
//   3. else the vehicle's next stop, labelled "Next stop" so nobody reads it as their own.
// Once a stop is chosen by rule 2 it is locked for the trip, so a few metres of GPS drift never swaps it.
enum RiderStop {
    struct Choice: Equatable {
        var row: Arrival
        var role: RideActivityState.StopRole
    }

    static let walkM = Arrivals.nearRouteM

    static func choose(rows: [Arrival], picked: Int?, locked: Int?, rider: GeoPoint?, onBus: Bool,
                       now: TimeInterval) -> Choice? {
        if let picked, let row = rows.first(where: { $0.id == picked }) { return Choice(row: row, role: .picked) }
        // A locked stop stays even after the vehicle passed it: that is the arrival.
        if let locked, let row = rows.first(where: { $0.id == locked }) { return Choice(row: row, role: .nearYou) }
        let upcoming = rows.upcoming(at: now)
        if !onBus, let rider {
            var best: (row: Arrival, distance: Double)?
            for row in upcoming {
                guard let latitude = row.latitude, let longitude = row.longitude else { continue }
                let distance = rider.meters(to: GeoPoint(latitude: latitude, longitude: longitude))
                if distance <= walkM, best == nil || distance < best!.distance { best = (row, distance) }
            }
            if let best { return Choice(row: best.row, role: .nearYou) }
        }
        if let row = upcoming.first { return Choice(row: row, role: .next) }
        return nil
    }

    // Stops left up to and including the target, counting only stops the vehicle has not reached. nil when none are.
    static func stopsAway(rows: [Arrival], target: Arrival, now: TimeInterval) -> Int? {
        let count = rows.upcoming(at: now).filter { $0.id <= target.id }.count
        return count > 0 ? count : nil
    }
}
