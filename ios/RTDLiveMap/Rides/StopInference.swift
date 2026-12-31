import Foundation

// Working out which stop a ride began at, from the trip's own stop list and where the vehicle (or phone) was.
// The answer is always marked inferred. When two stops are about as near, it says nothing: an unclear match is
// left unresolved rather than guessed.
enum StopInference {
    static let nearMeters = 120.0       // the stop must be this close
    static let separationMeters = 60.0  // and the next-nearest at least this much farther

    static func nearest(to point: GeoPoint, among rows: [Arrival]) -> StopRef? {
        let measured: [(row: Arrival, meters: Double)] = rows.compactMap { row in
            guard let latitude = row.latitude, let longitude = row.longitude else { return nil }
            return (row, point.meters(to: GeoPoint(latitude: latitude, longitude: longitude)))
        }.sorted { $0.meters < $1.meters }
        guard let best = measured.first, best.meters <= nearMeters else { return nil }
        if measured.count > 1, measured[1].meters - best.meters < separationMeters { return nil }
        return StopRef(name: best.row.stop, id: best.row.stopId.isEmpty ? nil : best.row.stopId,
                       latitude: best.row.latitude, longitude: best.row.longitude, inferred: true)
    }
}

// A ride as the card's button records it.
enum RideRecording {
    static func make(vehicle: Vehicle, route: Route, rows: [Arrival]?, now: Date) -> Ride {
        let place = GeoPoint(latitude: vehicle.latitude, longitude: vehicle.longitude)
        let stop = rows.flatMap { StopInference.nearest(to: place, among: $0) }
        let row = stop.flatMap { found in rows?.first { $0.stop == found.name && $0.stopId == (found.id ?? "") } }
        return Ride(boardedAt: now, route: vehicle.line, routeLabel: route.label, colorKey: route.colorKey,
                    vehicle: vehicle.number, trip: vehicle.trip.isEmpty ? nil : vehicle.trip,
                    direction: vehicle.directionName, destination: vehicle.destination,
                    boardingStop: stop, leavingStop: nil, place: place,
                    scheduledAt: row?.scheduled.map { Date(timeIntervalSince1970: $0) },
                    predictedAt: (row?.predicted == true) ? row?.time.map { Date(timeIntervalSince1970: $0) } : nil,
                    origin: .tapped, routeGuessed: vehicle.isGuess)
    }
}
