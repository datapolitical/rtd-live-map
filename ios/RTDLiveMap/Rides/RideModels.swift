import Foundation

// Rides the rider recorded on this phone. Nothing here talks to a server: the file lives in the app's own
// storage (RideStore) and these are plain values, so the tests can run them with made-up rides.

struct GeoPoint: Codable, Equatable, Hashable {
    var latitude: Double
    var longitude: Double

    // Metres, flat-earth approximation: exact enough for the few hundred metres the app ever compares.
    func meters(to other: GeoPoint) -> Double {
        let toRadians = Double.pi / 180
        let x = (other.longitude - longitude) * 111_320 * cos((latitude + other.latitude) / 2 * toRadians)
        let y = (other.latitude - latitude) * 110_540
        return (x * x + y * y).squareRoot()
    }
}

// A stop as the app knows it. `inferred` is true when the app worked the stop out (the one nearest the bus),
// so the screens can say so. A stop the app was told by the trip's own stop list is not inferred.
struct StopRef: Codable, Equatable {
    var name: String
    var id: String?
    var latitude: Double?
    var longitude: Double?
    var inferred: Bool

    var point: GeoPoint? {
        guard let latitude, let longitude else { return nil }
        return GeoPoint(latitude: latitude, longitude: longitude)
    }

    // What makes two records the same stop: its id when there is one, otherwise its name.
    var key: String {
        if let id, !id.isEmpty { return "id:" + id }
        return "name:" + name.lowercased()
    }
}

enum RideOrigin: String, Codable {
    case tapped               // the rider pressed "I'm on this bus"
    case suggestionConfirmed  // the app saw the phone move with one vehicle and the rider said yes
    case imported             // rides brought in from a MyRide file (MyRideImport.swift)
}

struct Ride: Codable, Identifiable, Equatable {
    var id = UUID()
    var boardedAt: Date
    var route: String
    var routeLabel: String
    var colorKey: String
    var vehicle: String
    var trip: String?
    var direction: String
    var destination: String
    var boardingStop: StopRef?        // nil: the stop could not be told apart from its neighbours
    var leavingStop: StopRef?         // only when known; nothing records it by default
    var place: GeoPoint?              // where the vehicle was when the ride was recorded
    var scheduledAt: Date?            // scheduled time at the boarding stop, when the trip's stops were known
    var predictedAt: Date?
    var origin: RideOrigin
    var note = ""
    var routeGuessed = false          // the relay was guessing the route: kept, but never used to learn trips
    // Only on imported rides. Both are optional so a rides file saved before they existed still opens.
    var scanId: String?               // the MyRide scan id (or one made from the row): a file is never added twice
    var trainTap: Bool?               // a tap on a station platform: the file does not say which line or vehicle

    // The vehicle as a rider reads it and as rides are compared. A ride saved before the app cut a train's id to its
    // plain number may hold "number~tag"; the saved text is left as it is and read through this.
    var vehicleNumber: String { Vehicle.plainNumber(vehicle) }

    var resolved: Bool { boardingStop != nil && !route.isEmpty && !routeGuessed }
    var isTrainTap: Bool { trainTap == true }
}

enum AddResult: Equatable {
    case added
    case duplicate(UUID)
}

// The whole list of rides, with the edits the app allows. Always sorted by time.
struct RideBook: Codable, Equatable {
    var version = 1
    private(set) var rides: [Ride] = []

    // A second tap on the same vehicle within half an hour is the same ride.
    static let duplicateWindow: TimeInterval = 30 * 60

    @discardableResult
    mutating func add(_ ride: Ride) -> AddResult {
        // A ride with no vehicle (a train tap) is never "the same vehicle" as another one.
        if !ride.vehicle.isEmpty, let same = rides.first(where: {
            $0.vehicleNumber == ride.vehicleNumber && abs($0.boardedAt.timeIntervalSince(ride.boardedAt)) < Self.duplicateWindow
        }) { return .duplicate(same.id) }
        rides.append(ride)
        sort()
        return .added
    }

    mutating func update(_ ride: Ride) {
        guard let at = rides.firstIndex(where: { $0.id == ride.id }) else { return }
        rides[at] = ride
        sort()
    }

    mutating func remove(_ id: UUID) { rides.removeAll { $0.id == id } }
    mutating func removeAll() { rides = [] }

    // The rides on one vehicle, given by its relay id or its plain number: a ride saved with a train's "number~tag"
    // and one saved with the number alone are the same vehicle.
    func ridesOnVehicle(_ vehicle: String) -> [Ride] {
        let number = Vehicle.plainNumber(vehicle)
        return rides.filter { $0.vehicleNumber == number }
    }

    // Imported rides that are not here yet, and how many are. A ride is already here when its scan id is (so the
    // same file twice, or a newer file that overlaps an older one, adds only what is new), or when it is on the
    // same vehicle within a minute of a ride recorded in the app. Rides with no vehicle never meet that second rule.
    func split(imported: [Ride]) -> (fresh: [Ride], already: Int) {
        var known = Set(rides.compactMap(\.scanId))
        var fresh = [Ride]()
        var already = 0
        for ride in imported {
            if let scan = ride.scanId, !known.insert(scan).inserted {
                already += 1
            } else if !ride.vehicle.isEmpty, rides.contains(where: {
                // Rides that came from a file are told apart by their scan ids, not by time.
                ($0.origin != .imported || $0.scanId == nil)
                    && $0.vehicleNumber == ride.vehicleNumber && abs($0.boardedAt.timeIntervalSince(ride.boardedAt)) < 60
            }) {
                already += 1
            } else {
                fresh.append(ride)
            }
        }
        return (fresh, already)
    }

    // Rides an importer brought in, skipping any already here (see split). Returns how many were added.
    mutating func merge(imported: [Ride]) -> Int {
        let fresh = split(imported: imported).fresh
        rides.append(contentsOf: fresh)
        sort()
        return fresh.count
    }

    var importedCount: Int { rides.filter { $0.origin == .imported }.count }

    // Takes away every ride that came from a file. Rides recorded in the app stay. Returns how many went.
    @discardableResult
    mutating func removeImported() -> Int {
        let before = rides.count
        rides.removeAll { $0.origin == .imported }
        return before - rides.count
    }

    private mutating func sort() { rides.sort { $0.boardedAt < $1.boardedAt } }

    func rides(onDay key: String) -> [Ride] { rides.filter { Denver.key($0.boardedAt) == key } }

    // Rides on Denver days from `first` to `last`, both included. Either end may be nil for no limit.
    func rides(from first: String?, to last: String?) -> [Ride] {
        rides.filter {
            let day = Denver.key($0.boardedAt)
            return (first.map { day >= $0 } ?? true) && (last.map { day <= $0 } ?? true)
        }
    }

    func countsByDay() -> [String: Int] {
        var counts = [String: Int]()
        for ride in rides { counts[Denver.key(ride.boardedAt), default: 0] += 1 }
        return counts
    }
}

// MARK: - Statistics

struct RouteTally: Equatable, Identifiable {
    var id: String { route }
    let route: String
    let label: String
    let colorKey: String
    let count: Int
}

struct PlaceTally: Equatable, Identifiable {
    var id: String
    let name: String
    let point: GeoPoint
    let count: Int
    let exact: Bool     // false: where the vehicle was, because the stop was never told apart
}

struct RideStats: Equatable {
    let boardings: Int
    let ridingDays: Int
    let routes: [RouteTally]
    let vehicles: [String]
    let places: [PlaceTally]

    static func make(from rides: [Ride]) -> RideStats {
        var days = Set<String>()
        var byRoute = [String: (label: String, color: String, count: Int)]()
        var vehicles = Set<String>()
        var byPlace = [String: (name: String, point: GeoPoint, count: Int, exact: Bool)]()
        for ride in rides {
            days.insert(Denver.key(ride.boardedAt))
            if !ride.route.isEmpty && !ride.routeGuessed {
                let old = byRoute[ride.route]
                byRoute[ride.route] = (ride.routeLabel, ride.colorKey, (old?.count ?? 0) + 1)
            }
            // A train tap has no vehicle: the station it names is never counted as one.
            if !ride.vehicle.isEmpty { vehicles.insert(ride.vehicleNumber) }
            if let stop = ride.boardingStop, let point = stop.point {
                let old = byPlace[stop.key]
                byPlace[stop.key] = (stop.name, point, (old?.count ?? 0) + 1, true)
            } else if let point = ride.place {
                let key = String(format: "near:%.3f,%.3f", point.latitude, point.longitude)
                let old = byPlace[key]
                byPlace[key] = ("Near " + String(format: "%.3f, %.3f", point.latitude, point.longitude), point,
                                (old?.count ?? 0) + 1, false)
            }
        }
        let routes = byRoute.map { RouteTally(route: $0.key, label: $0.value.label, colorKey: $0.value.color, count: $0.value.count) }
            .sorted { $0.count != $1.count ? $0.count > $1.count : $0.label.localizedStandardCompare($1.label) == .orderedAscending }
        let places = byPlace.map { PlaceTally(id: $0.key, name: $0.value.name, point: $0.value.point, count: $0.value.count, exact: $0.value.exact) }
            .sorted { $0.count != $1.count ? $0.count > $1.count : $0.id < $1.id }
        return RideStats(boardings: rides.count, ridingDays: days.count, routes: routes,
                         vehicles: vehicles.sorted { $0.localizedStandardCompare($1) == .orderedAscending }, places: places)
    }
}

// The date ranges the statistics offer. Each gives Denver day keys, either end nil for no limit.
enum StatsRange: Hashable {
    case all, last30Days, thisMonth, thisYear
    case custom(String, String)

    func bounds(now: Date) -> (first: String?, last: String?) {
        let parts = Denver.calendar.dateComponents([.year, .month], from: now)
        switch self {
        case .all: return (nil, nil)
        case .last30Days: return (Denver.key(Denver.addDays(now, -29)), Denver.key(now))
        case .thisMonth:
            return (String(format: "%04d-%02d-01", parts.year ?? 0, parts.month ?? 0), Denver.key(now))
        case .thisYear: return (String(format: "%04d-01-01", parts.year ?? 0), Denver.key(now))
        case .custom(let first, let last): return (min(first, last), max(first, last))
        }
    }
}

// MARK: - Month grid for the calendar

struct MonthGrid: Equatable {
    struct Cell: Equatable, Identifiable {
        var id: String { key }
        let day: Int
        let key: String
        let count: Int
    }

    let year: Int
    let month: Int
    let weeks: [[Cell?]]   // seven slots per week, nil for the days of other months

    static func make(year: Int, month: Int, counts: [String: Int]) -> MonthGrid {
        let calendar = Denver.calendar
        guard let first = calendar.date(from: DateComponents(year: year, month: month, day: 1, hour: 12)),
              let days = calendar.range(of: .day, in: .month, for: first) else {
            return MonthGrid(year: year, month: month, weeks: [])
        }
        let lead = (calendar.component(.weekday, from: first) - calendar.firstWeekday + 7) % 7
        var slots = [Cell?](repeating: nil, count: lead)
        for day in days {
            let key = String(format: "%04d-%02d-%02d", year, month, day)
            slots.append(Cell(day: day, key: key, count: counts[key] ?? 0))
        }
        while slots.count % 7 != 0 { slots.append(nil) }
        let weeks = stride(from: 0, to: slots.count, by: 7).map { Array(slots[$0..<$0 + 7]) }
        return MonthGrid(year: year, month: month, weeks: weeks)
    }

    static func title(year: Int, month: Int) -> String {
        let names = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
                     "October", "November", "December"]
        return names.indices.contains(month - 1) ? "\(names[month - 1]) \(year)" : "\(year)"
    }

    static func shifted(year: Int, month: Int, by months: Int) -> (year: Int, month: Int) {
        let index = year * 12 + (month - 1) + months
        return (index / 12, index % 12 + 1)
    }
}

// A day for the day view: "Wednesday, December 30".
enum DayTitle {
    static func text(forKey key: String) -> String {
        guard let date = Denver.date(fromKey: key) else { return key }
        let days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
        let months = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
                      "October", "November", "December"]
        let parts = Denver.calendar.dateComponents([.month, .day, .weekday], from: date)
        guard let month = parts.month, let day = parts.day, let weekday = parts.weekday else { return key }
        return "\(days[weekday - 1]), \(months[month - 1]) \(day)"
    }
}
