import Foundation
import CoreLocation

// What the map tells the rest of the app about itself, and what the app tells the map to draw beyond the vehicles.

struct ViewInfo: Equatable {
    var south: Double
    var north: Double
    var west: Double
    var east: Double
    var metresPerPoint: Double

    func contains(latitude: Double, longitude: Double) -> Bool {
        latitude >= south && latitude <= north && longitude >= west && longitude <= east
    }

    // Zoom 15 on the website is about 3.67 metres to a pixel at Denver's latitude (ARRIVAL_MIN_ZOOM): closer than
    // that the minutes are drawn on the buses, farther out the badges crowd and they are left off.
    static let minutesMetresPerPoint = 3.674
    var showsMinutes: Bool { metresPerPoint > 0 && metresPerPoint <= Self.minutesMetresPerPoint }
}

struct RiderFix: Equatable {
    var latitude: Double
    var longitude: Double
    var accuracy: Double

    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }
}

// The route picked in the search: every id the route goes by (an alias and the real route are one), its label
// and colour, its name.
struct RouteFilter: Equatable {
    let id: String
    let ids: Set<String>
    let label: String
    let colorKey: String
    let longName: String
}

// A count on the map that stands for vehicles not drawn one by one: a station's, or the yard at Platte.
struct CountMarker: Equatable, Identifiable {
    enum Kind { case hub, garage }
    let id: String
    let kind: Kind
    let label: String
    let count: Int
    let latitude: Double
    let longitude: Double
    let open: Bool

    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }
}

// A route's line for one direction and headsign.
struct RouteLine: Equatable {
    let key: String
    let colorKey: String
    let points: [CLLocationCoordinate2D]

    static func == (a: RouteLine, b: RouteLine) -> Bool {
        a.key == b.key && a.colorKey == b.colorKey && a.points.count == b.points.count
    }
}

struct HubOutline: Equatable {
    let id: String
    let points: [CLLocationCoordinate2D]

    static func == (a: HubOutline, b: HubOutline) -> Bool { a.id == b.id }
}

// Everything the map draws besides what its own parameters already say.
struct MapScene {
    var vehicles: [Vehicle] = []
    var counts: [CountMarker] = []
    var outlines: [HubOutline] = []
    var lines: [RouteLine] = []
    var hiddenLine: String?                 // the line of the bus whose card is open is not drawn twice
    var signs: [String: MinutesSign] = [:]  // the minutes on a bus, by vehicle id
    var foundStop: StopPlace?               // the ring on a stop found by the search
    var colourByDelay = false
    var combineBadges = false
    var minutesOn = false

    static let empty = MapScene()
}
