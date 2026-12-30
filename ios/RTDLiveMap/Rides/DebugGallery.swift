#if DEBUG
import SwiftUI

// Made-up rides, plainly: a few weekday trips on Route 15 from Colfax & Broadway around the time the screenshots are
// taken, and a spread of other rides over the month. Nothing here is a real person's trip.
enum SampleRides {
    static func stop(_ name: String, _ id: String, _ latitude: Double, _ longitude: Double) -> StopRef {
        StopRef(name: name, id: id, latitude: latitude, longitude: longitude, inferred: false)
    }

    static let broadwayColfax = stop("Colfax & Broadway", "S2", 39.7404, -104.9877)
    static let broadway = stop("Broadway Station", "S40", 39.7352, -104.9877)
    static let union = stop("Union Station", "S77", 39.7531, -105.0006)
    static let civic = stop("Civic Center Station", "S90", 39.7498, -104.9985)

    private static func ride(_ date: Date, _ route: String, _ colorKey: String, _ vehicle: String, _ direction: String,
                             _ destination: String, _ at: StopRef?, inferred: Bool = false) -> Ride {
        var boarding = at
        boarding?.inferred = inferred
        return Ride(boardedAt: date, route: route, routeLabel: route, colorKey: colorKey, vehicle: vehicle, trip: "sample-\(vehicle)",
                    direction: direction, destination: destination, boardingStop: boarding, leavingStop: nil,
                    place: boarding?.point, scheduledAt: nil, predictedAt: nil, origin: .tapped)
    }

    static func make(now: Date) -> [Ride] {
        var rides = [Ride]()
        let calendar = ServiceCalendar()
        let service = calendar.serviceDay(on: now)
        let minute = (Denver.minuteOfDay(now) + 12) % (24 * 60)
        var back = 1
        var usual = 0
        while usual < 8 && back < 40 {
            let day = Denver.addDays(now, -back)
            back += 1
            guard calendar.serviceDay(on: day) == service else { continue }
            rides.append(ride(Denver.date(on: day, minuteOfDay: minute + usual % 3), "15", "15", "61\(40 + usual)",
                              "Eastbound", "East Colfax", broadwayColfax))
            usual += 1
        }
        let others: [(Int, Int, String, String, String, String, StopRef?, Bool)] = [
            (2, 17 * 60 + 40, "0", "0", "6201", "Union Station", union, false),
            (3, 17 * 60 + 52, "A", "A", "4001", "Denver Airport", union, false),
            (5, 8 * 60 + 5, "0", "0", "6202", "Broadway Station", broadway, false),
            (6, 12 * 60 + 30, "FreeRide", "FREE", "6301", "Civic Center", civic, true),
            (9, 18 * 60 + 15, "20", "20", "6263", "Aurora", nil, false),
            (11, 7 * 60 + 50, "15", "15", "6250", "East Colfax", broadwayColfax, true),
            (14, 9 * 60 + 10, "A", "A", "4102", "Union Station", union, false),
            (17, 17 * 60 + 20, "0", "0", "6260", "Union Station", broadway, false)
        ]
        for item in others {
            let day = Denver.addDays(now, -item.0)
            rides.append(ride(Denver.date(on: day, minuteOfDay: item.1), item.2, item.3, item.4, "", item.5, item.6, inferred: item.7))
        }
        return rides
    }
}

extension SampleRides {
    // What the stop feed would say about the sample stop: the usual trip a little late (bus 6142 on the map, which is
    // heading for the stop from the west), a sooner departure of the same route, and a later one. Times are relative to now.
    static func observation(now: Date = Date()) -> StopObservation {
        let usual = Denver.date(on: now, minuteOfDay: (Denver.minuteOfDay(now) + 13) % (24 * 60))
        func departure(_ id: String, _ scheduled: Double, _ predicted: Double?) -> TripDeparture {
            TripDeparture(tripId: id, route: "15", scheduled: usual.addingTimeInterval(scheduled * 60),
                          predicted: predicted.map { usual.addingTimeInterval($0 * 60) }, canceled: false)
        }
        return StopObservation(stopKey: broadwayColfax.key, departures: [
            departure(SampleFleet.trip("6142"), 0, 3),
            departure("sample-sooner", -4, -2),
            departure("sample-later", 25, nil)
        ], observedAt: now.addingTimeInterval(-6))
    }
}

extension RidesHub {
    static func sample() -> RidesHub {
        let folder = FileManager.default.temporaryDirectory.appending(path: "rides-sample", directoryHint: .isDirectory)
        let store = RideStore(disk: RideDisk(folder: folder))
        store.seedForSamples(SampleRides.make(now: Date()))
        var settings = AlertSettings()
        settings.keepRides = true
        settings.learnTrips = true
        settings.notifications = true
        return RidesHub(store: store, settings: settings, observer: { _, _ in SampleRides.observation() })
    }
}

// Screens that are hard to reach in a screenshot run: `-SampleScreen liveactivity|calendar|day|stats|alerts`.
struct RidesGallery: View {
    static var requested: String? { UserDefaults.standard.string(forKey: "SampleScreen") }

    let screen: String
    @StateObject private var hub = RidesHub.sample()

    var body: some View {
        switch screen {
        case "liveactivity": LiveActivityGallery()
        case "calendar": NavigationStack { CalendarScreen(hub: hub) }
        case "day": NavigationStack { DayScreen(hub: hub, key: Denver.key(Denver.addDays(Date(), -2))) }
        case "stats": NavigationStack { StatsScreen(hub: hub) }
        case "alerts": NavigationStack { RidesSettingsScreen(hub: hub) }
        default: Text("Unknown sample screen: \(screen)")
        }
    }
}

struct LiveActivityGallery: View {
    private let info = RideInfo(routeLabel: "15", fillHex: Paint("15").fill.rideHex, inkHex: Paint("15").ink.rideHex,
                                isRail: false, destination: "East Colfax", stopName: "Colfax & Grant", vehicleId: "6142")

    private func minutes(_ value: Double) -> Date { Date().addingTimeInterval(value * 60) }

    private var live: RideActivityState {
        RideActivityState(scheduled: minutes(4), predicted: minutes(7), reportedAt: Date().addingTimeInterval(-15), basis: .live)
    }
    private var following: RideActivityState {
        RideActivityState(scheduled: minutes(2), predicted: minutes(3), reportedAt: Date().addingTimeInterval(-9), basis: .live,
                          nextStop: "Colfax & Grant")
    }
    private var timetable: RideActivityState {
        RideActivityState(scheduled: minutes(11), predicted: nil, reportedAt: nil, basis: .scheduleOnly)
    }
    private var old: RideActivityState {
        RideActivityState(scheduled: minutes(4), predicted: minutes(6), reportedAt: Date().addingTimeInterval(-8 * 60), basis: .live)
    }
    private var canceled: RideActivityState {
        RideActivityState(scheduled: minutes(4), predicted: nil, reportedAt: Date().addingTimeInterval(-20), basis: .live, canceled: true)
    }

    private func lock(_ title: String, _ state: RideActivityState, stale: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            RideLockScreenView(info: info, state: state, isStale: stale)
                .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 22))
        }
    }

    private func island(_ state: RideActivityState, stale: Bool = false) -> some View {
        VStack(spacing: 10) {
            HStack(spacing: 12) {
                HStack {
                    RideBadgeSmall(info: info, compact: true)
                    Spacer(minLength: 40)
                    RideIslandCompactTrailing(state: state, isStale: stale)
                }
                .padding(.horizontal, 12).frame(width: 220, height: 38)
                .background(Color.black, in: Capsule())
                RideBadgeSmall(info: info, compact: true)
                    .frame(width: 38, height: 38).background(Color.black, in: Circle())
            }
            VStack(spacing: 8) {
                HStack {
                    RideBadgeSmall(info: info)
                    Spacer()
                    RideCountdown(display: RideActivityDisplay.make(state, isStale: stale, now: Date()), now: Date(),
                                  size: .title3.weight(.bold)).frame(maxWidth: 110, alignment: .trailing)
                }
                RideIslandCenter(info: info, state: state)
                RideIslandBottom(state: state, isStale: stale)
            }
            .padding(16).frame(maxWidth: .infinity)
            .background(Color.black, in: RoundedRectangle(cornerRadius: 40))
        }
        .environment(\.colorScheme, .dark)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Live Activity (sample)").font(.title2.bold())
                lock("Lock Screen: following a vehicle", following)
                lock("Lock Screen: a stop, running late", live)
                lock("Lock Screen: timetable only", timetable)
                lock("Lock Screen: data is old", old, stale: true)
                lock("Lock Screen: canceled", canceled)
                Text("Dynamic Island: compact, minimal, expanded").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                island(live)
                Text("Dynamic Island: old data").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                island(old, stale: true)
            }
            .padding()
        }
    }
}
#endif
