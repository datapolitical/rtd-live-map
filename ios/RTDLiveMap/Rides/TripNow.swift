import Foundation

// Today's departure for the usual trip the banner shows: which departure the stop feed has for it, when it is
// expected, whether its vehicle is on the map and how recently that vehicle reported. Plain functions of the stop
// feed's answer, the vehicles on the map and the clock, so the tests can replay a late bus, a canceled one and old
// data. The words come from RideActivityDisplay, the same rules the Live Activity follows: old data is said to be
// old, a canceled trip is said to be canceled, and a missing time is never turned into "on time".

struct VehicleSighting: Equatable {
    var id: String
    var tripId: String
    var point: GeoPoint
    var reportedAt: Date?       // nil: the feed gave no time for this report
    var isRail: Bool
}

struct TripNow: Equatable {
    enum Also: Equatable {
        case sooner(Date)               // another departure of this route from this stop, predicted to leave sooner
        case next(Date, live: Bool)     // the one after, when this one is canceled, due or gone
    }

    var tripId: String                  // empty when no departure fits the usual time
    var state: RideActivityState        // what a Live Activity for this departure would hold
    var vehicle: VehicleSighting?
    var also: Also?
}

enum TripNowBuilder {
    static func make(trip: LearnedTrip, expected: Date, observation: StopObservation,
                     sightings: [VehicleSighting], now: Date) -> TripNow {
        let departures = observation.departures
        guard let found = AlertEngine.match(departures, trip: trip, expected: expected, includingCanceled: true) else {
            let state = RideActivityState(scheduled: nil, predicted: nil, reportedAt: observation.observedAt, basis: .unavailable)
            return TripNow(tripId: "", state: state, vehicle: nil, also: nil)
        }
        let vehicle = found.tripId.isEmpty ? nil : sightings.first { $0.tripId == found.tripId }
        // The data is only as new as the older of the vehicle's own report and the stop feed's answer. A vehicle with
        // no report time makes the time unknown, which counts as old.
        let reported: Date?
        if let vehicle { reported = vehicle.reportedAt.map { min($0, observation.observedAt) } } else { reported = observation.observedAt }
        let basis: RideActivityState.Basis
        if found.predicted != nil { basis = .live }
        else if found.scheduled != nil { basis = .scheduleOnly }
        else { basis = .unavailable }
        let state = RideActivityState(scheduled: found.scheduled, predicted: found.predicted, reportedAt: reported,
                                      basis: basis, canceled: found.canceled)
        return TripNow(tripId: found.tripId, state: state, vehicle: found.canceled ? nil : vehicle,
                       also: also(for: found, among: departures, trip: trip, now: now))
    }

    private static func also(for found: TripDeparture, among departures: [TripDeparture],
                             trip: LearnedTrip, now: Date) -> TripNow.Also? {
        func following() -> TripNow.Also? {
            let later = departures.compactMap { other -> (Date, Bool)? in
                guard other.route == trip.route, other.tripId != found.tripId, !other.canceled,
                      let time = other.predicted ?? other.scheduled, time > now else { return nil }
                return (time, other.predicted != nil)
            }.min { $0.0 < $1.0 }
            return later.map { .next($0.0, live: $0.1) }
        }
        if found.canceled { return following() }
        guard let predicted = found.predicted else { return nil }
        if let better = AlertEngine.alternative(departures, than: found, predicted: predicted, trip: trip, now: now),
           let time = better.predicted {
            return .sooner(time)
        }
        // Due now or just gone: the next one is what the rider wants to know about.
        return predicted <= now.addingTimeInterval(60) ? following() : nil
    }
}

// The lines on the banner for one moment.
struct TripNowText: Equatable {
    var lead: String                    // "12 min", "Due now", "Scheduled 8:10 AM", "Canceled", "Last known 8:14 AM"
    var status: String                  // "4 min late", "On time", "Schedule only", "Not updated"; empty when it repeats the lead
    var detail: String
    var vehicle: String?                // "Bus 6150 reported 12 s ago"
    var also: String?
    var tone: RideActivityDisplay.Tone
    var current: Bool

    static func make(_ today: TripNow, at date: Date) -> TripNowText {
        let display = RideActivityDisplay.make(today.state, isStale: false, now: date)
        let lead = display.target.map { minutes($0.timeIntervalSince(date)) } ?? display.headline
        var vehicle: String?
        if let sighting = today.vehicle { vehicle = vehicleLine(sighting, at: date) }
        return TripNowText(lead: lead, status: display.status == lead ? "" : display.status, detail: display.detail,
                           vehicle: vehicle, also: today.also.map(alsoLine), tone: display.tone, current: display.current)
    }

    // Minutes away, rounded up so a bus 20 seconds off is "1 min" and one that is due is "Due now".
    static func minutes(_ seconds: TimeInterval) -> String {
        let whole = max(1, Int((seconds / 60).rounded(.up)))
        if whole < 60 { return "\(whole) min" }
        return whole % 60 == 0 ? "\(whole / 60) hr" : "\(whole / 60) hr \(whole % 60) min"
    }

    static func vehicleLine(_ sighting: VehicleSighting, at date: Date) -> String {
        let noun = sighting.isRail ? "Train" : "Bus"
        guard let reported = sighting.reportedAt else { return "\(noun) \(Vehicle.plainNumber(sighting.id)): report time unknown" }
        let age = max(0, Int(date.timeIntervalSince(reported)))
        let word = age > Int(RideActivityState.freshSeconds) ? "last reported" : "reported"
        return "\(noun) \(Vehicle.plainNumber(sighting.id)) \(word) \(RideActivityDisplay.elapsed(age)) ago"
    }

    static func alsoLine(_ also: TripNow.Also) -> String {
        switch also {
        case .sooner(let time): return "Sooner: \(Denver.clock(time)) (predicted)"
        case .next(let time, let live): return "Next: \(Denver.clock(time)) (\(live ? "predicted" : "scheduled"))"
        }
    }
}

// Where to point the map for a trip: the boarding stop and the vehicle, both in view with room around them, and
// never closer than about a kilometre across. A vehicle far off is left out: the minutes say where it stands.
enum TripFraming {
    static let farthestMeters = 8000.0
    static let margin = 1.8
    static let leastLatitude = 0.008        // about 900 m
    static let leastLongitude = 0.012       // about 1 km at Denver's latitude

    struct Region: Equatable {
        var center: GeoPoint
        var latitudeSpan: Double
        var longitudeSpan: Double
    }

    static func region(stop: GeoPoint, vehicle: GeoPoint?) -> Region? {
        guard let vehicle, stop.meters(to: vehicle) <= farthestMeters else { return nil }
        let center = GeoPoint(latitude: (stop.latitude + vehicle.latitude) / 2, longitude: (stop.longitude + vehicle.longitude) / 2)
        return Region(center: center,
                      latitudeSpan: max(leastLatitude, abs(stop.latitude - vehicle.latitude) * margin),
                      longitudeSpan: max(leastLongitude, abs(stop.longitude - vehicle.longitude) * margin))
    }
}
