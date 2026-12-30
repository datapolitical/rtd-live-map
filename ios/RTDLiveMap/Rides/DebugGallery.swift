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

// Screens that are hard to reach in a screenshot run: `-SampleScreen liveactivity|liveactivity2|liveactivity3|liveactivity4|calendar|day|stats|alerts`.
struct RidesGallery: View {
    static var requested: String? { UserDefaults.standard.string(forKey: "SampleScreen") }

    let screen: String
    @StateObject private var hub = RidesHub.sample()

    var body: some View {
        switch screen {
        case "liveactivity": LiveActivityGallery(page: 1)
        case "liveactivity2": LiveActivityGallery(page: 2)
        case "liveactivity3": LiveActivityGallery(page: 3)
        case "liveactivity4": LiveActivityGallery(page: 4)
        case "calendar": NavigationStack { CalendarScreen(hub: hub) }
        case "day": NavigationStack { DayScreen(hub: hub, key: Denver.key(Denver.addDays(Date(), -2))) }
        case "stats": NavigationStack { StatsScreen(hub: hub) }
        case "alerts": NavigationStack { RidesSettingsScreen(hub: hub) }
        default: Text("Unknown sample screen: \(screen)")
        }
    }
}

// The Live Activity's Lock Screen card and Dynamic Island, with made-up vehicles, in four pages (one screenshot each):
// 1 the agreed layout (picked stop, near you, next stop, now), 2 long names and old or missing data, 3 arrived,
// no time, a usual trip and a train, 4 the Dynamic Island.
struct LiveActivityGallery: View {
    let page: Int

    private func info(_ label: String = "20", to destination: String = "Colfax & Billings", stop: String = "", rail: Bool = false,
                      vehicle: String = "6142") -> RideInfo {
        RideInfo(routeLabel: label, fillHex: Paint(label).fill.rideHex, inkHex: Paint(label).ink.rideHex, isRail: rail,
                 destination: destination, stopName: stop, vehicleId: vehicle)
    }

    private func at(_ value: Double) -> Date { Date().addingTimeInterval(value * 60) }

    private func live(_ minutes: Double, late: Double = 5, stop: String = "16th & California", role: RideActivityState.StopRole = .picked,
                      away: Int? = 3, reported: Double = -9) -> RideActivityState {
        RideActivityState(scheduled: at(minutes - late), predicted: at(minutes), reportedAt: Date().addingTimeInterval(reported), basis: .live,
                          stopName: stop, role: role, stopsAway: away)
    }

    private func lock(_ title: String, _ info: RideInfo, _ state: RideActivityState, stale: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            RideLockScreenView(info: info, state: state, isStale: stale)
                .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 22))
        }
    }

    private func island(_ title: String, _ info: RideInfo, _ state: RideActivityState, stale: Bool = false) -> some View {
        let text = RideCardText.make(info: info, state: state, isStale: stale, now: Date())
        return VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
            VStack(spacing: 8) {
                HStack(spacing: 12) {
                    HStack {
                        RideBadgeSmall(info: info, compact: true)
                        Spacer(minLength: 40)
                        RideIslandCompactTrailing(text: text)
                    }
                    .padding(.horizontal, 12).frame(width: 220, height: 38)
                    .background(Color.black, in: Capsule())
                    RideBadgeSmall(info: info, compact: true)
                        .frame(width: 38, height: 38).background(Color.black, in: Circle())
                }
                VStack(spacing: 6) {
                    HStack(alignment: .top) {
                        RideBadgeSmall(info: info)
                        RideIslandCenter(text: text).frame(maxWidth: .infinity)
                        RideIslandTrailing(text: text)
                    }
                    RideIslandBottom(text: text)
                }
                .padding(16).frame(maxWidth: .infinity)
                .background(Color.black, in: RoundedRectangle(cornerRadius: 36))
            }
            .environment(\.colorScheme, .dark)
        }
    }

    private var long: String { "Extraordinarily Long Boulevard & Northwest Something Parkway Station" }

    @ViewBuilder private var content: some View {
        switch page {
        case 1:
            Text("Following a vehicle (sample)").font(.title3.bold())
            lock("Stop you picked, late", info(), live(8))
            lock("Closest stop to you, on time", info(), live(12, late: 0, stop: "Colfax & Speer", role: .nearYou, away: 7))
            lock("Only the next stop (no pick, nothing near)", info(), live(2, late: -1, stop: "17th St & Market St", role: .next, away: 1))
            lock("Under a minute", info(), live(0.6, late: 1, stop: "16th & California", away: 1))
        case 2:
            Text("Names, old data, timetable (sample)").font(.title3.bold())
            lock("Very long names", info("20", to: long), live(8, stop: RideWords.shorten(long, limit: RideWords.stopLimit)))
            lock("Timetable only (no live position)", info(), RideActivityState(scheduled: at(11), predicted: nil, reportedAt: nil, basis: .scheduleOnly,
                                                                              stopName: "16th & California"))
            lock("Marked old by the system", info(), live(8), stale: true)
            lock("Not updated for 8 minutes", info(), live(8, reported: -8 * 60))
            lock("Canceled", info(), RideActivityState(scheduled: at(4), predicted: nil, reportedAt: Date().addingTimeInterval(-20), basis: .live,
                                                       stopName: "16th & California", canceled: true))
        case 3:
            Text("Arrived, no time, usual trip, train (sample)").font(.title3.bold())
            lock("Arrived", info(), RideActivityFeed.arrived(live(0, late: 0, away: 1), at: at(-0.5), now: Date()))
            lock("Its time passed, nothing updated since", info(), live(-30, reported: -35 * 60), stale: true)
            lock("RTD has no time for the stop", info(), RideActivityState(scheduled: nil, predicted: nil, reportedAt: nil, basis: .unavailable,
                                                                           stopName: "16th & California"))
            lock("Usual trip (fixed boarding stop)", info("15", to: "East Colfax", stop: "Colfax & Grant", vehicle: ""),
                 RideActivityState(scheduled: at(5), predicted: at(7), reportedAt: Date().addingTimeInterval(-15), basis: .live))
            lock("Train", info("A", to: "Denver Airport", stop: "Union Station", rail: true),
                 live(14, late: 0, stop: "Union Station", role: .nearYou, away: 4))
        default:
            Text("Dynamic Island (sample)").font(.title3.bold())
            island("Compact (trailing '8m'), minimal, expanded", info(), live(8))
            island("Next stop, early", info(), live(2, late: -1, stop: "17th St & Market St", role: .next, away: 1))
            island("Very long names", info("20", to: long), live(8, stop: RideWords.shorten(long, limit: RideWords.stopLimit)))
            island("Old data", info(), live(8), stale: true)
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) { content }.padding()
        }
    }
}
#endif
