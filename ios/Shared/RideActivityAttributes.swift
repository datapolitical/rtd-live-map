import Foundation
#if canImport(ActivityKit)
import ActivityKit

// The fixed part of a Live Activity the rider starts for one vehicle or one departure. What changes over time is
// RideActivityState. The two together must stay under four kilobytes, so only short text lives here.
struct RideActivityAttributes: ActivityAttributes {
    typealias ContentState = RideActivityState

    enum Kind: String, Codable, Hashable {
        case vehicle      // following a bus or train: its next stop
        case departure    // one stop of the trip: when it gets there
    }

    var kind: Kind
    var routeLabel: String
    var fillHex: String       // the route's badge colors, as the map draws them
    var inkHex: String
    var isRail: Bool
    var destination: String
    var stopName: String      // a usual trip's boarding stop; empty for a followed vehicle, whose stop is in the state
    var vehicleId: String
    var tripId: String
    var stopSequence: Int?
    var scheduledStart: Bool  // true when the app asked for the activity to start later by itself
    var place: String?        // for a learned trip's departure: the boarding stop's key, so a tap can find it

    var link: URL? { RideLink.url(vehicle: vehicleId, trip: tripId, stopSequence: stopSequence, place: place) }
}
#endif

#if canImport(ActivityKit)
extension RideActivityAttributes {
    var info: RideInfo {
        RideInfo(routeLabel: routeLabel, fillHex: fillHex, inkHex: inkHex, isRail: isRail,
                 destination: destination, stopName: stopName, vehicleId: vehicleId)
    }
}
#endif
