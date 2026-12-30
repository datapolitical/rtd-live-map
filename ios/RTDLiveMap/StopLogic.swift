import Foundation
import CoreLocation

// Finding a stop and what comes there next: public/stops.mjs, departures.mjs (the parts a stop's card uses),
// saved-stops.mjs and stop-photos.mjs as plain functions. The stops come from the file the website publishes
// (stops.json); every time comes from the live feed. A trip that ends at the stop, lets nobody board there or is not
// in the file is left out; with nothing to go by the answer is nil, never a wrong list.

// MARK: Names the rider knows

enum Rider {
    private static let rail: Set<String> = ["101C", "101D", "101E", "101T", "103W", "107R", "113B", "113G", "117N"]

    // departures.mjs riderRoute: RTD's internal rail ids (101E, 113B ...) are the letter riders know (E, B ...).
    static func route(_ id: String) -> String {
        rail.contains(id) ? String(id.suffix(1)) : id
    }

    private static let linePrefix = try! NSRegularExpression(pattern: "^[A-Z][- ]Line\\s+(?:to\\s+)?")

    // departures.mjs riderHead: "E-Line RidgeGate" -> "RidgeGate"; the badge already says the line.
    static func head(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let range = NSRange(trimmed.startIndex..., in: trimmed)
        let stripped = linePrefix.stringByReplacingMatches(in: trimmed, range: range, withTemplate: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return stripped.isEmpty ? trimmed : stripped
    }

    // departures.mjs minutesText.
    static func minutes(_ seconds: Double) -> String {
        if seconds < 60 { return "now" }
        let m = Int((seconds / 60 + 0.5).rounded(.down))
        return m >= 100 ? "\(m / 60)h" : "\(m)m"
    }
}

// MARK: The stops file

struct StopPlace: Equatable, Hashable {
    let id: String
    let name: String
    let dir: String
    let latitude: Double
    let longitude: Double
    let ids: [String]
    let gates: [String: String]
    let routes: [String]
    let words: [String]

    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }

    // stops.mjs stopSubText: which way its buses go, its number, its routes.
    func subText(routes limit: Int = 0) -> String {
        let way = dir.isEmpty ? "" : dir.prefix(1).uppercased() + dir.dropFirst()
        var list = ""
        if limit > 0, !routes.isEmpty {
            list = routes.prefix(limit).joined(separator: ", ") + (routes.count > limit ? " …" : "")
        }
        return [way, ids.count == 1 ? "stop \(id)" : "", list].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

struct TripPattern: Equatable {
    let route: String
    let head: String
    let last: String
    let closed: Set<String>
}

struct StopsFile {
    struct Run { let first: Int; let last: Int; let pattern: TripPattern }

    let feed: String
    let places: [StopPlace]
    let runs: [Run]
    let byStop: [String: Int]

    func place(forStop id: String) -> StopPlace? { byStop[id].map { places[$0] } }

    // stops.mjs tripOf: what a trip is, or nil for a trip the file does not know.
    func tripOf(_ trip: String) -> TripPattern? {
        guard !trip.isEmpty, trip.allSatisfy({ $0.isASCII && $0.isNumber }), let number = Int(trip) else { return nil }
        var low = 0
        var high = runs.count - 1
        while low <= high {
            let mid = (low + high) >> 1
            let run = runs[mid]
            if number < run.first { high = mid - 1 }
            else if number > run.last { low = mid + 1 }
            else { return run.pattern }
        }
        return nil
    }

    // stops.mjs decodeStops: nil for anything the app cannot read. A file that does not add up is never half used.
    static func decode(_ data: Data) -> StopsFile? {
        guard let file = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return decode(file)
    }

    static func decode(_ file: [String: Any]) -> StopsFile? {
        guard (file["v"] as? NSNumber)?.intValue == 1,
              let rawPlaces = file["places"] as? [[Any]], let trips = file["trips"] as? [NSNumber],
              let names = file["names"] as? [String], let dirs = file["dirs"] as? [String],
              let routes = file["routes"] as? [String], let heads = file["heads"] as? [String],
              let rawPatterns = file["patterns"] as? [[Any]] else { return nil }
        func index(_ value: Any?, below count: Int) -> Int? {
            guard let number = value as? NSNumber, number.intValue >= 0, number.intValue < count else { return nil }
            return number.intValue
        }
        var places: [StopPlace] = []
        places.reserveCapacity(rawPlaces.count)
        var byStop: [String: Int] = [:]
        for row in rawPlaces {
            guard row.count >= 6, let name = index(row[0], below: names.count),
                  let lat = row[2] as? NSNumber, let lng = row[3] as? NSNumber,
                  let ids = row[4] as? [String], let first = ids.first,
                  let routeIndexes = row[5] as? [NSNumber] else { return nil }
            let dir = (row[1] as? NSNumber).flatMap { dirs.indices.contains($0.intValue) ? dirs[$0.intValue] : nil } ?? ""
            let where_ = row.count > 6 ? (row[6] as? [String] ?? []) : []
            var gates: [String: String] = [:]
            for (i, id) in ids.enumerated() { gates[id] = i < where_.count ? where_[i] : "" }
            var seen = Set<String>()
            for r in routeIndexes {
                guard routes.indices.contains(r.intValue) else { return nil }
                seen.insert(Rider.route(routes[r.intValue]))
            }
            let place = StopPlace(id: first, name: names[name], dir: dir, latitude: lat.doubleValue / 1e5,
                                  longitude: lng.doubleValue / 1e5, ids: ids, gates: gates,
                                  routes: seen.sorted { Words.before($0, $1) }, words: StopSearch.words(names[name]))
            for id in ids where byStop[id] == nil { byStop[id] = places.count }
            places.append(place)
        }
        var patterns: [TripPattern] = []
        for row in rawPatterns {
            guard row.count >= 4, let route = index(row[0], below: routes.count), let head = index(row[1], below: heads.count),
                  let last = row[2] as? String, let closed = row[3] as? [String] else { return nil }
            patterns.append(TripPattern(route: routes[route], head: Rider.head(heads[head]), last: last, closed: Set(closed)))
        }
        var runs: [Run] = []
        var end = 0
        var i = 0
        while i + 2 < trips.count {
            let first = end + trips[i].intValue
            end = first + trips[i + 1].intValue - 1
            guard patterns.indices.contains(trips[i + 2].intValue) else { return nil }
            runs.append(Run(first: first, last: end, pattern: patterns[trips[i + 2].intValue]))
            i += 3
        }
        return StopsFile(feed: file["feed"] as? String ?? "", places: places, runs: runs, byStop: byStop)
    }
}

// MARK: Searching stops

enum StopSearch {
    static let minNumber = 4        // digits before a number is taken for a stop's
    static let listMinutes = 90     // what the stop's list looks ahead
    static let timesShown = 3       // departures per line

    // RTD's own short forms, so a street typed in full finds its stops.
    private static let short: [String: String] = [
        "street": "st", "avenue": "ave", "av": "ave", "boulevard": "blvd", "road": "rd", "drive": "dr",
        "parkway": "pkwy", "highway": "hwy", "lane": "ln", "court": "ct", "place": "pl", "circle": "cir",
        "stn": "station", "north": "n", "south": "s", "east": "e", "west": "w"
    ]
    private static let skip: Set<String> = ["and", "at", "the", "stop"]

    static func words(_ text: String) -> [String] {
        let cleaned = text.lowercased().replacingOccurrences(of: "'", with: "")
            .replacingOccurrences(of: "\u{2019}", with: "").replacingOccurrences(of: ".", with: "")
        return cleaned.split(whereSeparator: { !($0.isASCII && ($0.isLetter || $0.isNumber)) })
            .map(String.init).filter { !skip.contains($0) }
    }

    // Whether every typed word starts a different word of the stop: 2 when all are whole words, 1 when some only
    // start one, 0 when not.
    private static func matches(_ typed: [String], _ own: [String]) -> Int {
        var left = own
        var whole = true
        for word in typed {
            let abbreviation = short[word] ?? word
            var at = left.firstIndex { $0 == word || $0 == abbreviation }
            if at == nil {
                at = left.firstIndex { $0.hasPrefix(word) }
                whole = false
            }
            guard let found = at else { return 0 }
            left.remove(at: found)
        }
        return whole ? 2 : 1
    }

    // Stops for the query: the one with that number, or those whose name has the typed words; the closest to
    // `near` first.
    static func search(_ file: StopsFile?, _ query: String, near: CLLocationCoordinate2D? = nil) -> [StopRow] {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let file, !text.isEmpty else { return [] }
        func distance(_ place: StopPlace) -> Double {
            guard let near else { return 0 }
            return Geo.metres(place.latitude, place.longitude, near.latitude, near.longitude)
        }
        if text.allSatisfy({ $0.isASCII && $0.isNumber }), text.count >= minNumber {
            var rows: [StopRow] = []
            var used = Set<String>()
            for id in file.byStop.keys.sorted() where id.hasPrefix(text) {
                let place = file.places[file.byStop[id] ?? 0]
                if used.contains(place.id) { continue }
                used.insert(place.id)
                rows.append(StopRow(rank: id == text ? 0 : 1, place: place, number: id, distance: distance(place)))
            }
            return rows.sorted { a, b in
                if a.rank != b.rank { return a.rank < b.rank }
                if a.distance != b.distance { return a.distance < b.distance }
                return (a.number ?? "") < (b.number ?? "")
            }
        }
        let typed = words(text)
        if typed.isEmpty || text.count < 2 || (typed.count == 1 && typed[0].allSatisfy { $0.isASCII && $0.isNumber }) { return [] }
        var rows: [StopRow] = []
        for place in file.places {
            let own = place.dir.isEmpty ? place.words : place.words + [place.dir]
            let hit = matches(typed, own)
            if hit == 0 { continue }
            let rank = hit == 2 ? (typed.count == place.words.count ? 0 : 1) : 2
            rows.append(StopRow(rank: rank, place: place, number: nil, distance: distance(place)))
        }
        return rows.sorted { a, b in
            if a.rank != b.rank { return a.rank < b.rank }
            if a.distance != b.distance { return a.distance < b.distance }
            return a.place.id < b.place.id
        }
    }
}

// MARK: What comes next

struct Departure: Equatable {
    let trip: String
    let route: String
    let head: String
    let gate: String
    let stop: String
    let seconds: Double
    let live: Bool
}

struct DepartureGroup: Equatable {
    let key: String
    let route: String
    let head: String
    let gate: String
    let free: Bool
    var deps: [Departure]
}

enum Departures {
    static let freeRoutes: Set<String> = ["FREE", "FMR"]

    // stops.mjs stopDepartures. Nil when there is nothing to go by: no fresh message, or most of the trips due there
    // are not in the file (it is older than RTD's schedule).
    static func at(place: StopPlace, file: StopsFile?, message: StopsMessage?, nowMs: Double,
                   liveTrips: Set<String> = [], maxMinutes: Int = StopSearch.listMinutes) -> [Departure]? {
        guard let nowS = Arrivals.relayNowS(message, nowMs: nowMs), let message, let file else { return nil }
        var list: [Departure] = []
        var known = 0
        var unknown = 0
        for stop in place.ids.prefix(Arrivals.maxWatchIds) {
            guard let entry = message.stops[stop] else { continue }
            let skipped = Set(entry.skipped)
            var lastCall: [String: Double] = [:]   // a trip that ends here: its last call is where everybody gets off
            for call in entry.times where file.tripOf(call.trip)?.last == stop {
                lastCall[call.trip] = max(call.time, lastCall[call.trip] ?? 0)
            }
            for call in entry.times {
                guard let what = file.tripOf(call.trip) else { unknown += 1; continue }
                known += 1
                let seconds = call.time - nowS
                if skipped.contains(call.trip) || what.closed.contains(stop) || lastCall[call.trip] == call.time
                    || seconds < 0 || seconds > Double(maxMinutes) * 60 { continue }
                list.append(Departure(trip: call.trip, route: Rider.route(what.route), head: what.head,
                                      gate: place.gates[stop] ?? "", stop: stop, seconds: seconds,
                                      live: liveTrips.contains(call.trip)))
            }
        }
        if unknown > known { return nil }
        // A bus that calls at two of a station's stops is one bus: only the first of its calls is listed.
        var seen = Set<String>()
        let sorted = list.enumerated().sorted { a, b in
            a.element.seconds != b.element.seconds ? a.element.seconds < b.element.seconds : a.offset < b.offset
        }.map(\.element)
        return sorted.filter { seen.insert($0.trip).inserted }
    }

    // departures.mjs groupDepartures: one line per route and destination (and gate, when asked), free routes last.
    static func group(_ list: [Departure], byGate: Bool = false) -> [DepartureGroup] {
        var order: [String] = []
        var groups: [String: DepartureGroup] = [:]
        for d in list {
            let key = byGate ? "\(d.route)|\(d.head)|\(d.gate)" : "\(d.route)|\(d.head)"
            if groups[key] == nil {
                order.append(key)
                groups[key] = DepartureGroup(key: key, route: d.route, head: d.head, gate: d.gate,
                                             free: freeRoutes.contains(d.route), deps: [])
            }
            groups[key]?.deps.append(d)
        }
        let all = order.compactMap { groups[$0] }
        return all.filter { !$0.free } + all.filter { $0.free }
    }
}

// MARK: Saved stops

struct SavedStop: Codable, Equatable {
    let id: String
    let name: String
    let sub: String
}

// saved-stops.mjs: the stops somebody saved with the star, kept on this phone only, in the order they were saved.
// The same text the website keeps, so a list can be checked by the same examples.
struct SavedStopList: Equatable {
    static let key = "rtd-map-saved-stops"
    private(set) var stops: [SavedStop] = []

    init() {}

    init(text: String?) {
        guard let text, let data = text.data(using: .utf8),
              let file = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              (file["v"] as? NSNumber)?.intValue == 1, let rows = file["stops"] as? [[String: Any]] else { return }
        stops = rows.compactMap { row in
            guard let id = row["id"] as? String, !id.isEmpty, let name = row["name"] as? String, !name.isEmpty else { return nil }
            return SavedStop(id: id, name: name, sub: row["sub"] as? String ?? "")
        }
    }

    // nil when nothing is saved (the website removes the key then).
    var text: String? {
        guard !stops.isEmpty else { return nil }
        guard let data = try? JSONSerialization.data(withJSONObject: [
            "v": 1, "stops": stops.map { ["id": $0.id, "name": $0.name, "sub": $0.sub] }
        ]) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    // By any of the place's stop numbers: RTD may add a gate to a station and change which one is first.
    func has(_ place: StopPlace) -> Bool { stops.contains { place.ids.contains($0.id) } }

    // Saves the place, or takes it out when it is saved; says whether it is saved now.
    @discardableResult
    mutating func toggle(_ place: StopPlace) -> Bool {
        let save = !has(place)
        stops.removeAll { place.ids.contains($0.id) }
        if save { stops.append(SavedStop(id: place.id, name: place.name, sub: place.subText())) }
        return save
    }

    mutating func remove(_ id: String) { stops.removeAll { $0.id == id } }
}

// MARK: Stop photos

struct StopPhoto: Equatable {
    let id: String
    let name: String
    let dir: String
    let url: URL

    // stop-photos.mjs captionFor.
    var caption: String { dir.isEmpty ? name : "\(name) · heading \(dir)" }
}

struct StopPhotoList {
    static let credit = "Photo: RTD stop survey, images from Mapillary"
    static let mapillary = URL(string: "https://www.mapillary.com")!
    static let license = URL(string: "https://creativecommons.org/licenses/by-sa/4.0/")!

    let base: String
    let byId: [String: (name: String, dir: String)]

    // stop-photos.mjs decodePhotoList: nil unless the file is the format the website publishes.
    static func decode(_ data: Data) -> StopPhotoList? {
        guard let file = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              (file["v"] as? NSNumber)?.intValue == 1, let base = file["base"] as? String,
              base.hasPrefix("https://"), base.hasSuffix("/"), base.dropFirst(8).contains("/"),
              let ids = file["ids"] as? [NSNumber], let names = file["names"] as? [String],
              let dirs = file["dirs"] as? [String], names.count == ids.count, dirs.count == ids.count else { return nil }
        var byId: [String: (name: String, dir: String)] = [:]
        for (i, id) in ids.enumerated() where !names[i].isEmpty { byId[id.stringValue] = (names[i], dirs[i]) }
        return StopPhotoList(base: base, byId: byId)
    }

    func photo(for stopId: String) -> StopPhoto? {
        guard let entry = byId[stopId], let url = URL(string: "\(base)\(stopId).webp") else { return nil }
        return StopPhoto(id: stopId, name: entry.name, dir: entry.dir, url: url)
    }
}
