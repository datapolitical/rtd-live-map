import Foundation
import CoreGraphics
import CoreLocation
import UIKit

// The map's decisions as plain functions and values, so the unit tests can run them without a screen.
// Each rule is the web's (public/display.mjs, public/live-status.mjs, public/map.js); the comments say which.

enum ServiceDirection: Equatable {
    case east, west, north, south

    // map.js serviceDirection: the first of east, west, north, south found in RTD's direction name.
    init?(name: String) {
        let text = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if text.contains("east") { self = .east }
        else if text.contains("west") { self = .west }
        else if text.contains("north") { self = .north }
        else if text.contains("south") { self = .south }
        else { return nil }
    }
}

// Which end of the downtown FreeRide a vehicle is heading for.
enum FreeEnd: Equatable { case union, civic, unknown }

enum PositionState: Equatable {
    case current   // reported less than two minutes ago
    case old       // two minutes or more
    case unknown   // the feed gave no fix time
}

enum Light: Equatable { case normal, lit, faded }

enum MarkerKind: Equatable {
    case badge             // a route badge
    case dot               // no route known or guessed: a small dim dot
    case freeRide(FreeEnd) // the endpoint-coded circle
}

struct MarkerLook: Equatable {
    let kind: MarkerKind
    let guessed: Bool            // the orange ring: only for a route the relay guessed
    let direction: ServiceDirection?
    let position: PositionState
    let light: Light
}

enum Marker {
    // display.mjs guessedFreeRideEnd + map.js freeRideTarget.
    static func freeEnd(_ vehicle: Vehicle) -> FreeEnd {
        func named(_ text: String) -> FreeEnd? {
            text == "union" ? .union : (text == "civic" ? .civic : nil)
        }
        if vehicle.route.isEmpty {
            return vehicle.guessedRoute == "FREE" ? (named(vehicle.freeRideTarget) ?? .unknown) : .unknown
        }
        if let end = named(vehicle.freeRideTarget) { return end }
        // freeride.mjs: eastbound trips end at Civic Center, westbound ones at Union Station.
        let direction = vehicle.directionName.lowercased()
        if direction.contains("east") { return .civic }
        if direction.contains("west") { return .union }
        return .unknown
    }

    // display.mjs markerLook.
    static func look(_ vehicle: Vehicle, at now: TimeInterval, selectedLine: String) -> MarkerLook {
        let position = vehicle.positionState(at: now)
        let light = light(of: vehicle, selectedLine: selectedLine)
        let direction = ServiceDirection(name: vehicle.directionName)
        if vehicle.route == "FREE" {
            return MarkerLook(kind: .freeRide(freeEnd(vehicle)), guessed: false, direction: nil,
                              position: position, light: light)
        }
        if vehicle.isGuess {
            if vehicle.guessedRoute == "FREE" {
                let end = freeEnd(vehicle)
                if end != .unknown {
                    return MarkerLook(kind: .freeRide(end), guessed: true, direction: nil,
                                      position: position, light: light)
                }
                // The plain unassigned marker, ringed, until the relay is sure of the end.
                return MarkerLook(kind: .dot, guessed: true, direction: direction, position: position, light: light)
            }
            return MarkerLook(kind: .badge, guessed: true, direction: direction, position: position, light: light)
        }
        if vehicle.line.isEmpty {
            return MarkerLook(kind: .dot, guessed: false, direction: direction, position: position, light: light)
        }
        return MarkerLook(kind: .badge, guessed: false, direction: direction, position: position, light: light)
    }

    // display.mjs lightState: the tapped bus's route stays lit and the rest fade.
    static func light(of vehicle: Vehicle, selectedLine: String) -> Light {
        if selectedLine.isEmpty { return .normal }
        return vehicle.line == selectedLine ? .lit : .faded
    }

    // app.css .vehicle-marker-wrap.vehicle-faded
    static let fadedAlpha: CGFloat = 0.9
}

// Where a map move should land. Pure geometry; the map view applies it.
enum Framing {
    // Leaflet zoom 15 at Denver's latitude (156543 m x cos 39.74 / 2^15) in metres per screen point.
    // The web zooms in to this when it takes the rider to a vehicle or a stop and never zooms out.
    static let streetMetersPerPoint = ViewInfo.minutesMetresPerPoint

    // MapKit fits the region it is asked for inside the map's own margins (the status bar is under the map), so the view
    // it gives back is wider than the one asked for: 3.85 to 3.95 m/pt for an ask of 3.674 on Chris's iPhone, about 5 to
    // 8 per cent. The app therefore asks for a scale 10 per cent closer, which lands inside the limit for the minutes
    // (3.674) even when MapKit gives back 10 per cent more. The limit itself is not loosened: it stays the web's zoom 15.
    static let mapKitSlack = 0.90
    static let framedMetersPerPoint = streetMetersPerPoint * mapKitSlack

    static func isFarOut(metersPerPoint: Double) -> Bool { metersPerPoint > streetMetersPerPoint }

    // map.js keepSelectedInView: pan only when the point has left the usable area, by exactly the distance
    // that brings it back inside the margin. The vector is how far the map's centre must move.
    static func pan(point: CGPoint, bounds: CGSize, insets: UIEdgeInsets) -> CGVector? {
        let minX = insets.left, maxX = bounds.width - insets.right
        let minY = insets.top, maxY = bounds.height - insets.bottom
        guard bounds.width > 0, bounds.height > 0, minX < maxX, minY < maxY else { return nil }
        let x = min(max(point.x, minX), maxX)
        let y = min(max(point.y, minY), maxY)
        let dx = point.x - x
        let dy = point.y - y
        if abs(dx) < 1 && abs(dy) < 1 { return nil }
        return CGVector(dx: dx, dy: dy)
    }
}

// What is selected and whether the map follows it. map.js: openCard, dragstart/zoomstart, pickStop, backToBus.
struct Selection: Equatable {
    private(set) var vehicle: String?
    private(set) var following = false
    private(set) var stop: Int?   // the picked stop's sequence

    mutating func select(_ id: String?) {
        vehicle = id
        following = id != nil
        stop = nil
    }

    // The rider panned or zoomed: they have chosen a view, so it is not pulled back on the next update.
    mutating func riderMoved() { following = false }

    // The card's centre button: the map goes to the vehicle and follows it again.
    mutating func recenter() { if vehicle != nil { following = true } }

    // Picking a stop (list or map) stops following. Picking the picked stop again in the list goes back to
    // the bus. Returns true when the map should go to the stop.
    mutating func pick(stop sequence: Int, fromMap: Bool) -> Bool {
        guard vehicle != nil else { return false }
        if stop == sequence && !fromMap {
            backToBus()
            return false
        }
        stop = sequence
        following = false
        return true
    }

    mutating func backToBus() {
        guard vehicle != nil else { return }
        stop = nil
        following = true
    }

    // The bus has passed the picked stop.
    mutating func dropStop(ifMissingFrom upcoming: [Int]) {
        if let stop, !upcoming.contains(stop) { self.stop = nil }
    }
}

// Tapping the same spot again steps through the vehicles stacked there (map.js openClickedCard).
struct StackCycle {
    private(set) var ids: [String] = []

    mutating func reset() { ids = [] }

    // `hit` is every vehicle under the finger, nearest first. `sameSpot` says the finger is where the last
    // pile was first tapped. Returns the vehicle to open and whether this started a new pile.
    mutating func tap(hit: [String], selected: String?, sameSpot: Bool) -> (id: String, fresh: Bool)? {
        guard let nearest = hit.first else { return nil }
        if let selected, hit.contains(selected), nearest == selected || sameSpot {
            let remembered = ids.filter { hit.contains($0) }
            let pile = remembered.count > 1 ? remembered : hit
            if pile.count > 1, let at = pile.firstIndex(of: selected) {
                return (pile[(at + 1) % pile.count], false)
            }
            return (selected, false)
        }
        ids = hit
        return (nearest, true)
    }
}

enum LocationFailure: Equatable {
    case denied   // the person or a profile refused location: the only case worth an alert
    case retry    // no fix yet: try again, quietly
    case quiet    // anything else: no alert

    static func classify(_ error: Error) -> LocationFailure {
        let issue = error as NSError
        guard issue.domain == kCLErrorDomain else { return .quiet }
        if issue.code == CLError.denied.rawValue { return .denied }
        if issue.code == CLError.locationUnknown.rawValue || issue.code == CLError.network.rawValue { return .retry }
        return .quiet
    }
}

// What the app does about location when it opens, as the web's page does (map.js getCurrentPosition at load): ask
// when nothing has been decided, read once when allowed, and say nothing when refused. The arrow's message stays for
// a tap on the arrow.
enum OpenAsk: Equatable {
    case askPermission
    case readNow
    case nothing

    static func onOpen(_ status: CLAuthorizationStatus) -> OpenAsk {
        switch status {
        case .notDetermined: return .askPermission
        case .authorizedAlways, .authorizedWhenInUse: return .readNow
        default: return .nothing
        }
    }
}

// map.js updateLiveCurrentLocation: the first reading after open moves the map once, to the rider and no farther out
// than zoom 15, unless the rider has already moved the map (riderMovedMap). Later readings move the dot only.
// Added here: nor when something else has already framed the map (a vehicle, a stop, a route, a usual trip).
struct OpenFix: Equatable {
    private(set) var spent = false   // hasCenteredOnBrowserLocation

    mutating func moves(riderMoved: Bool, framed: Bool) -> Bool {
        guard !spent else { return false }
        spent = true
        return !riderMoved && !framed
    }
}

// Backgrounding. The web closes its socket after a minute hidden and opens a new one on return.
enum Hidden {
    static let keepSeconds: TimeInterval = 60
    static let silenceLimit: TimeInterval = 30   // live-status.mjs STALE_RECONNECT_MS

    static func shouldReconnect(socketOpen: Bool, silence: TimeInterval) -> Bool {
        !socketOpen || silence > silenceLimit
    }
}

struct MapCommand {
    enum Kind {
        case center   // go to the point, keep the zoom
        case street   // go to the point, zoom in to street level only if further out than that
        case fit      // fit all the points
        case stop     // bring a stop into view
        case route    // fit the points, but never closer than zoom 14: a single bus must not zoom in to street level
        case region   // go back to a view: the centre, then the span (latitude and longitude deltas) as a second point
        case found    // a stop found by the search: street level at least, a little above the middle, clear of its card
    }

    let token = UUID()
    let kind: Kind
    let points: [CLLocationCoordinate2D]

    init(_ kind: Kind, _ points: [CLLocationCoordinate2D]) {
        self.kind = kind
        self.points = points
    }
}

enum DenverClock {
    private static let formatter: DateFormatter = {
        let clock = DateFormatter()
        clock.locale = Locale(identifier: "en_US")
        clock.timeZone = TimeZone(identifier: "America/Denver")
        clock.dateFormat = "h:mm a"
        return clock
    }()

    static func string(_ time: TimeInterval) -> String {
        formatter.string(from: Date(timeIntervalSince1970: time))
    }
}

extension Array where Element == Arrival {
    // map.js upcomingStops: stops with a time that has not passed, in order.
    func upcoming(at now: TimeInterval) -> [Arrival] {
        filter { ($0.time ?? -1) >= now }.sorted { $0.id < $1.id }
    }

    // display.mjs routeLineLatLngs: every stop that has a position, in order.
    var path: [CLLocationCoordinate2D] {
        sorted { $0.id < $1.id }.compactMap { stop in
            guard let latitude = stop.latitude, let longitude = stop.longitude else { return nil }
            return CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
        }
    }
}

extension Vehicle {
    var coordinate: CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }

    var serviceDirection: ServiceDirection? { ServiceDirection(name: directionName) }
}
