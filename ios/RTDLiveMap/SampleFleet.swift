#if DEBUG
import Foundation

// Made-up vehicles around downtown Denver for the `-SampleFleet` launch argument and the CI screenshots.
// Several overlap on purpose: a pile at 16th and Stout, a pair on Colfax, trains at Union Station.
enum SampleFleet {
    static let routes: [String: Route] = [
        "15": Route(label: "15", name: "East Colfax Avenue", isRail: false, colorKey: "15"),
        "0": Route(label: "0", name: "Broadway", isRail: false, colorKey: "0"),
        "A": Route(label: "A", name: "Union Station to Denver Airport", isRail: true, colorKey: "A"),
        "E": Route(label: "E", name: "Union Station to RidgeGate", isRail: true, colorKey: "E"),
        "W": Route(label: "W", name: "Union Station to Jefferson County", isRail: true, colorKey: "W"),
        "D": Route(label: "D", name: "Union Station to Littleton", isRail: true, colorKey: "D"),
        "FREE": Route(label: "FREE", name: "16th Street FreeMallRide", isRail: false, colorKey: "FREE", shortName: "FreeRide"),
        "FMR": Route(label: "FMR", name: "Free MetroRide", isRail: false, colorKey: "FMR", shortName: "MetroRide")
    ]

    private static func vehicle(_ id: String, _ route: String, _ longitude: Double, _ latitude: Double,
                                _ direction: String, _ destination: String, now: TimeInterval,
                                seen: TimeInterval = 12, guess: String = "", end: String = "",
                                garage: Bool = false, unknownTime: Bool = false, delay: Double? = nil,
                                yard: String = "") -> Vehicle {
        Vehicle(id: id, route: route, trip: route.isEmpty ? "" : trip(id),
                longitude: longitude, latitude: latitude, reported: now - seen, occupancy: 1,
                destination: destination, guessedRoute: guess, atGarage: garage, delay: delay,
                uncertain: unknownTime, directionName: direction, freeRideTarget: end, garageName: yard)
    }

    // RTD's trip ids are numbers; so are these, so the stops file in SampleSite can name them.
    static func trip(_ vehicle: String) -> String { "9" + vehicle }

    static func fleet(now: TimeInterval) -> Fleet {
        let list = [
            // Trains at Union Station and Civic Center
            vehicle("4001", "A", -105.0010, 39.7540, "Eastbound", "Denver Airport", now: now, seen: 7, delay: 30),
            vehicle("4102", "E", -105.0006, 39.7537, "Southbound", "RidgeGate", now: now, seen: 14, delay: 420),
            vehicle("4210", "W", -105.0016, 39.7545, "Westbound", "Jefferson County", now: now, seen: 9, delay: -300),
            vehicle("4301", "D", -104.9866, 39.7410, "Southbound", "Littleton", now: now, seen: 21, delay: 0),
            vehicle("4103", "E", -104.9869, 39.7413, "Northbound", "Union Station", now: now, seen: 5, delay: 120),
            // Colfax: the selected bus and its neighbour overlap
            vehicle("6142", "15", -104.9975, 39.7404, "Eastbound", "East Colfax", now: now, seen: 9, delay: 180),
            vehicle("6143", "15", -104.9979, 39.7405, "Eastbound", "East Colfax", now: now, seen: 16, delay: -420),
            vehicle("6150", "15", -104.9935, 39.7403, "Westbound", "Downtown", now: now, seen: 33, delay: 60),
            vehicle("6151", "15", -104.9835, 39.7402, "Eastbound", "East Colfax", now: now, seen: 18, delay: -60),
            vehicle("6250", "15", -104.9912, 39.7404, "Eastbound", "East Colfax", now: now, seen: 11, delay: 540),
            vehicle("6330", "15", -104.9822, 39.7410, "Eastbound", "East Colfax", now: now, seen: 310),
            // Broadway and the cross streets
            vehicle("6201", "0", -104.9877, 39.7440, "Northbound", "Union Station", now: now, seen: 8, delay: 0),
            vehicle("6202", "0", -104.9877, 39.7352, "Southbound", "Broadway Station", now: now, seen: 19, delay: -180),
            vehicle("6260", "0", -104.9878, 39.7502, "Northbound", "Union Station", now: now, seen: 26),
            vehicle("6210", "6", -104.9855, 39.7429, "Westbound", "Downtown", now: now, seen: 15),
            vehicle("6331", "6", -104.9830, 39.7440, "Eastbound", "Lowry", now: now, unknownTime: true),
            vehicle("6220", "10", -104.9870, 39.7447, "Eastbound", "Colfax", now: now, seen: 6, delay: 240),
            vehicle("6221", "10", -104.9868, 39.7447, "Westbound", "Downtown", now: now, seen: 22),
            vehicle("6261", "10", -104.9901, 39.7481, "Southbound", "Downtown", now: now, seen: 13),
            // A pile at 16th and Stout
            vehicle("6230", "43", -104.9950, 39.7479, "Southbound", "Union Station", now: now, seen: 10, delay: 90),
            vehicle("6231", "43", -104.9952, 39.7480, "Northbound", "Union Station", now: now, seen: 17),
            vehicle("6232", "20", -104.9948, 39.7478, "Eastbound", "Aurora", now: now, seen: 24),
            vehicle("6233", "16", -104.9953, 39.7478, "Westbound", "Downtown", now: now, seen: 8),
            vehicle("6262", "43", -104.9946, 39.7481, "Northbound", "Union Station", now: now, seen: 29),
            vehicle("6240", "83L", -104.9990, 39.7512, "Eastbound", "Downtown", now: now, seen: 12),
            vehicle("6241", "ART", -105.0015, 39.7545, "Southbound", "Union Station", now: now, seen: 20),
            vehicle("6263", "20", -104.9982, 39.7455, "Eastbound", "Aurora", now: now, seen: 14),
            // The Free MetroRide: the web's badge says FMR
            vehicle("6350", "FMR", -104.9993, 39.7421, "Eastbound", "Civic Center", now: now, seen: 8, delay: 0),
            // FreeRide both ways, one with no end known
            vehicle("6301", "FREE", -104.9985, 39.7498, "Eastbound", "Civic Center", now: now, seen: 9, end: "civic"),
            vehicle("6302", "FREE", -104.9962, 39.7468, "Eastbound", "Civic Center", now: now, seen: 15),
            vehicle("6303", "FREE", -104.9930, 39.7440, "Westbound", "Union Station", now: now, seen: 7, end: "union"),
            vehicle("6304", "FREE", -104.9905, 39.7418, "", "", now: now, seen: 11),
            vehicle("6305", "FREE", -104.9890, 39.7402, "Westbound", "Union Station", now: now, seen: 18),
            vehicle("6306", "FREE", -104.9995, 39.7507, "Westbound", "Union Station", now: now, seen: 6, end: "union"),
            // Routes the relay is guessing: the FreeRide with a known end, one with none, and a bus
            vehicle("6310", "", -104.9970, 39.7470, "", "Civic Center", now: now, seen: 12, guess: "FREE", end: "civic"),
            vehicle("6311", "", -104.9940, 39.7452, "", "", now: now, seen: 12, guess: "FREE"),
            vehicle("6312", "", -104.9860, 39.7390, "Westbound", "Aurora", now: now, seen: 12, guess: "20"),
            // No route at all
            vehicle("6320", "", -104.9915, 39.7470, "", "", now: now, seen: 16),
            vehicle("6321", "", -104.9980, 39.7440, "", "", now: now, seen: 25),
            // Parked at a garage: hidden, and Platte's yard, which is only ever a count on the map
            vehicle("6999", "", -104.9900, 39.7540, "", "", now: now, garage: true),
            vehicle("6990", "", -105.0034, 39.7592, "", "", now: now, garage: true, yard: "Platte"),
            vehicle("6991", "", -105.0036, 39.7590, "", "", now: now, garage: true, yard: "Platte"),
            vehicle("6992", "", -105.0033, 39.7591, "", "", now: now, garage: true, yard: "Platte")
        ]
        return Fleet(sequence: 1, sourceTime: now - 9,
                     vehicles: Dictionary(uniqueKeysWithValues: list.map { ($0.id, $0) }), routes: routes)
    }

    private static let names = [
        "Colfax & Kalamath", "Colfax & Speer", "Colfax & Auraria Pkwy", "Colfax & Elati", "Colfax & Bannock",
        "Colfax & Broadway", "Colfax & Lincoln", "Colfax & Grant", "Colfax & Pennsylvania", "Colfax & Logan",
        "Colfax & Clarkson", "Colfax & Marion", "Colfax & Downing", "Colfax & Gaylord", "Colfax & York",
        "Colfax & Josephine", "Colfax & Colorado", "Colfax & Monaco", "Colfax & Quebec", "Colfax & Syracuse"
    ]

    // The trip of bus 6142: twenty stops along Colfax. Bus 6142 sits between the sixth and seventh,
    // so the first six are behind it and the line still runs through them.
    static func stops(now: TimeInterval) -> [Arrival] {
        names.enumerated().map { index, name in
            let ahead = Double(index - 5)
            return Arrival(id: index + 1, stop: name, time: now + ahead * 90 - 20, predicted: index < 14,
                           stopId: "S\(index + 1)",
                           latitude: 39.7403 + 0.0002 * sin(Double(index) * 0.6),
                           longitude: -105.0080 + Double(index) * 0.0020)
        }
    }
}
#endif
