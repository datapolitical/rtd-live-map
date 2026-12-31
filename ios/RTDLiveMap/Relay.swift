import Foundation
import CoreFoundation
import zlib

// Schema 2, all=1. Column order and delta semantics match public/relay.mjs.
// Keep the socket's private baseline independent of anything drawn from disk or HTTP.
enum Relay {
    typealias Object = [String: Any]
    static let limit = 4 * 1024 * 1024

    // Never inflate unbounded data. The relay sends small frames as plain JSON.
    static func unpack(_ data: Data) throws -> Data {
        guard data.count <= limit else { throw FeedError.tooLarge }
        guard data.starts(with: [0x1f, 0x8b]) else { return data }
        var stream = z_stream()
        guard inflateInit2_(&stream, 31, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK
        else { throw FeedError.invalid }
        defer { inflateEnd(&stream) }
        return try data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> Data in
            stream.next_in = UnsafeMutablePointer(mutating: raw.bindMemory(to: UInt8.self).baseAddress)
            stream.avail_in = uInt(data.count)
            var result = Data()
            var chunk = [UInt8](repeating: 0, count: 32768)
            while true {
                let status = chunk.withUnsafeMutableBytes { bytes -> Int32 in
                    stream.next_out = bytes.bindMemory(to: UInt8.self).baseAddress
                    stream.avail_out = uInt(bytes.count)
                    return inflate(&stream, Z_NO_FLUSH)
                }
                let count = chunk.count - Int(stream.avail_out)
                guard result.count + count <= limit else { throw FeedError.tooLarge }
                result.append(contentsOf: chunk.prefix(count))
                if status == Z_STREAM_END, stream.avail_in == 0 { return result }
                guard status == Z_OK, count > 0 else { throw FeedError.invalid }
            }
        }
    }

    private static func number(_ field: Any?) -> Double? {
        guard let value = field as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
              value.doubleValue.isFinite else { return nil }
        return value.doubleValue
    }

    private static func integer(_ field: Any?) -> Int? {
        guard let value = number(field) else { return nil }
        return Int(exactly: value)
    }

    private static func id(_ field: Any?) throws -> String {
        guard let id = field as? String, !id.isEmpty else { throw FeedError.invalid }
        return id
    }

    private static func readRoutes(_ field: Any?) -> [String: Route]? {
        guard let table = field as? Object, let columns = table["columns"] as? [String],
              let rows = table["rows"] as? [[Any]] else { return nil }
        var result = [String: Route]()
        for row in rows {
            func text(_ name: String) -> String? {
                guard let i = columns.firstIndex(of: name), row.indices.contains(i),
                      let value = row[i] as? String, !value.isEmpty else { return nil }
                return value
            }
            guard let key = text("id") else { continue }
            let real = text("kind") == "alias" ? text("of") : nil
            // A badge says the route's id, as the web's does (display.mjs badgeStyle: `label: route`): "FMR" for the
            // Free MetroRide, not the relay's short name "MetroRide".
            result[key] = Route(label: key, name: text("longName") ?? "",
                                isRail: text("mode")?.lowercased() == "rail", colorKey: text("of") ?? key,
                                alias: real, shortName: text("shortName"))
        }
        return result
    }

    private static func vehicle(_ row: [Any], previous: Vehicle? = nil,
                                deltaTime: Double? = nil, unknownTime: Bool = false) throws -> Vehicle {
        guard row.count >= 12, let x = number(row[4]), let y = number(row[5]),
              let t = number(row[7]) else { throw FeedError.invalid }
        let key = try id(row[0])
        func offset(_ value: Double, _ base: Double?) -> Double {
            guard deltaTime != nil else { return value }
            return floor((base ?? 0) * 100000 + value + 0.5) / 100000
        }
        let lon = offset(x, previous?.longitude)
        let lat = offset(y, previous?.latitude)
        guard (-180...180).contains(lon), (-90...90).contains(lat),
              lon != 0 || lat != 0 else { throw FeedError.invalid }
        // null preserves the old field. An empty string explicitly clears it.
        let route = row[1] as? String ?? previous?.route ?? ""
        let trip = row[2] as? String ?? previous?.trip ?? ""
        func extra(_ index: Int) -> Any? { row.indices.contains(index) ? row[index] : nil }
        let carry = row.count == 12 ? previous : nil
        let guess = extra(14) as? String ?? carry?.guessedRoute ?? ""
        let headsign = (route.isEmpty ? extra(15) : extra(12)) as? String
        return Vehicle(id: key, route: route, trip: trip, longitude: lon, latitude: lat,
                       reported: (deltaTime ?? 0) + t, occupancy: integer(row[8]),
                       destination: headsign ?? carry?.destination ?? "",
                       guessedRoute: guess, atGarage: extra(18) as? Bool ?? carry?.atGarage ?? false,
                       delay: number(extra(21)) ?? carry?.delay,
                       uncertain: unknownTime || (extra(22) as? Bool ?? carry?.uncertain ?? false),
                       directionName: extra(13) as? String ?? carry?.directionName ?? "",
                       freeRideTarget: extra(20) as? String ?? carry?.freeRideTarget ?? "",
                       garageName: extra(19) as? String ?? carry?.garageName ?? "")
    }

    // Like tripStopsFrom in public/relay.mjs: a stop needs only its sequence. Times are optional; so are the
    // position and the stop id (the line and the map dots use what is there).
    private static func arrival(_ row: Object) -> Arrival? {
        guard let seq = integer(row["stopSequence"]) else { return nil }
        let name = row["stopName"] as? String ?? ""
        let predicted = number(row["predictedArrival"]) ?? number(row["predictedDeparture"])
        let stamp = predicted ?? number(row["scheduledArrival"]) ?? number(row["scheduledDeparture"])
        func seconds(_ value: Double) -> TimeInterval { value < 1e11 ? value : value / 1000 }
        let reference: String
        if let text = row["stopId"] as? String { reference = text }
        else if let value = row["stopId"] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() { reference = value.stringValue }
        else { reference = "" }
        return Arrival(id: seq, stop: name.isEmpty ? "Unnamed stop" : name, time: stamp.map(seconds),
                       predicted: predicted != nil, stopId: reference,
                       latitude: number(row["lat"]), longitude: number(row["lng"]),
                       scheduled: (number(row["scheduledArrival"]) ?? number(row["scheduledDeparture"])).map(seconds),
                       status: row["status"] as? String ?? "",
                       predictedArrival: number(row["predictedArrival"]).map(seconds),
                       predictedDeparture: number(row["predictedDeparture"]).map(seconds))
    }

    // This nonisolated async entry point keeps decompression, JSON parsing and
    // fleet updates off the main actor. Each socket awaits it before reading again.
    // Like classifyMessage in public/relay.mjs: junk is ignored, another schema version is an error the app
    // cannot recover from, and a message of this schema in a shape that cannot be read is `malformed`.
    static func decode(_ bytes: Data, after previous: Fleet?) async throws -> Frame {
        let unpacked: Data
        do { unpacked = try unpack(bytes) } catch FeedError.invalid { return .ignore }
        guard let m = (try? JSONSerialization.jsonObject(with: unpacked)) as? Object else { return .ignore }
        if m["type"] as? String == "trip", let trip = m["tripId"] as? String {
            let stops = (m["stops"] as? [Object])?.compactMap(arrival).sorted { $0.id < $1.id }
            return .trip(trip, stops)
        }
        guard let version = integer(m["v"]) else { return .ignore }
        guard version == 2 else { throw FeedError.wrongVersion }
        let kind = m["kind"] as? String
        guard number(m["at"]) != nil else { throw FeedError.malformed(snapshot: kind == "snapshot") }
        if kind == "tick" { return .tick(integer(m["seq"])) }
        do {
            return try state(m, kind: kind, after: previous)
        } catch FeedError.invalid {
            throw FeedError.malformed(snapshot: kind == "snapshot")
        }
    }

    private static func state(_ m: Object, kind: String?, after previous: Fleet?) throws -> Frame {
        guard let seq = integer(m["seq"]), seq >= 0, seq < Int.max else { throw FeedError.invalid }
        switch kind {
        case "snapshot":
            guard let payload = m["vehicles"] as? Object, let at = number(payload["at"]),
                  let rows = payload["list"] as? [[Any]] else { throw FeedError.invalid }
            let uncertain = Set(payload["uncertain"] as? [String] ?? [])
            var map = [String: Vehicle](minimumCapacity: rows.count)
            for row in rows {
                let key = try id(row.first)
                let item = try vehicle(row, unknownTime: uncertain.contains(key))
                guard map.updateValue(item, forKey: key) == nil else { throw FeedError.invalid }
            }
            return .snapshot(Fleet(sequence: seq, sourceTime: at, vehicles: map,
                                   routes: readRoutes(m["routes"]) ?? previous?.routes ?? [:]))
        case "update":
            guard let previous, seq == previous.sequence + 1 else { throw FeedError.gap }
            guard let at = number(m["vehiclesAt"]), let changed = m["changed"] as? [[Any]],
                  let gone = (m["gone"] ?? [String]()) as? [String],
                  let seen = (m["seen"] ?? [[Any]]()) as? [[Any]] else { throw FeedError.invalid }
            // Never publish a partially applied revision.
            var map = previous.vehicles
            for key in gone { map.removeValue(forKey: key) }
            for row in changed {
                let key = try id(row.first)
                map[key] = try vehicle(row, previous: map[key], deltaTime: at)
            }
            for pair in seen {
                guard pair.count == 2, let stamp = number(pair[1]) else { throw FeedError.invalid }
                let key = try id(pair[0])
                guard map[key] != nil else { throw FeedError.gap }
                map[key]?.reported = stamp
            }
            return .update(Fleet(sequence: seq, sourceTime: at, vehicles: map, routes: previous.routes))
        default:
            return .ignore
        }
    }
}
