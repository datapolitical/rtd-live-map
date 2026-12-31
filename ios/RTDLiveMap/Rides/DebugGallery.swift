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

extension SampleRides {
    static let louisiana = stop("Louisiana & Pearl Station", "S120", 39.6932, -104.9809)

    // Three usual trips that need no clock to read: a weekday evening bus, a Saturday morning bus and an early weekday train,
    // each ridden on three different days at the same minute. The early one has part of its checking time in quiet hours.
    static func tripAlertRides(now: Date) -> [Ride] {
        var rides = [Ride]()
        let calendar = ServiceCalendar()
        func days(_ service: ServiceDay) -> [Date] {
            var found = [Date]()
            var back = 1
            while found.count < 3 && back < 60 {
                let day = Denver.addDays(now, -back)
                back += 1
                if calendar.serviceDay(on: day) == service { found.append(day) }
            }
            return found
        }
        for (index, day) in days(.weekday).enumerated() {
            rides.append(ride(Denver.date(on: day, minuteOfDay: 17 * 60 + 10), "15", "15", "62\(10 + index)",
                              "Eastbound", "East Colfax", broadwayColfax))
            rides.append(ride(Denver.date(on: day, minuteOfDay: 6 * 60 + 30), "A", "A", "41\(10 + index)",
                              "Westbound", "Union Station", louisiana))
        }
        for (index, day) in days(.saturday).enumerated() {
            rides.append(ride(Denver.date(on: day, minuteOfDay: 9 * 60 + 40), "0", "0", "63\(10 + index)",
                              "Southbound", "Broadway Station", broadway))
        }
        return rides
    }
}

extension RidesHub {
    // A hub with alerts on whose usual trips are the three above, or none at all. The rides are added after the hub exists,
    // so it learns them the way it does when a rider records one.
    static func sampleTripAlerts(empty: Bool) -> RidesHub {
        let folder = FileManager.default.temporaryDirectory.appending(path: "rides-sample-trip-alerts\(empty ? "-empty" : "")", directoryHint: .isDirectory)
        let store = RideStore(disk: RideDisk(folder: folder))
        var settings = AlertSettings()
        settings.keepRides = true
        settings.learnTrips = true
        settings.notifications = true
        let hub = RidesHub(store: store, settings: settings, observer: { _, _ in nil })
        store.seedForSamples(empty ? [] : SampleRides.tripAlertRides(now: Date()))
        return hub
    }
}

// The Trip suggestions and alerts page opened on the list of trips the app will check: three made-up trips, or none.
struct TripAlertsGallery: View {
    @StateObject private var hub: RidesHub

    init(empty: Bool) { _hub = StateObject(wrappedValue: RidesHub.sampleTripAlerts(empty: empty)) }

    var body: some View {
        NavigationStack { RidesSettingsScreen(hub: hub, scrollTo: RidesSettingsScreen.afterTripAlerts) }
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

// Screens that are hard to reach in a screenshot run: `-SampleScreen liveactivity|liveactivity2|liveactivity3|liveactivity4|connectionlock|connectionlock2|connectionisland|calendar|day|stats|alerts|tripalerts|tripalertsempty|import|importday|importsettings|importformat`.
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
        case "connectionlock": ConnectionActivityGallery(page: 1)
        case "connectionlock2": ConnectionActivityGallery(page: 2)
        case "connectionisland": ConnectionActivityGallery(page: 3)
        case "calendar": NavigationStack { CalendarScreen(hub: hub) }
        case "day": NavigationStack { DayScreen(hub: hub, key: Denver.key(Denver.addDays(Date(), -2))) }
        case "stats": NavigationStack { StatsScreen(hub: hub) }
        case "alerts": NavigationStack { RidesSettingsScreen(hub: hub) }
        case "tripalerts": TripAlertsGallery(empty: false)
        case "tripalertsempty": TripAlertsGallery(empty: true)
        case "import": ImportGallery(page: .preview)
        case "importday": ImportGallery(page: .day)
        case "importsettings": ImportGallery(page: .settings)
        case "importformat": ImportGallery(page: .format)
        default: Text("Unknown sample screen: \(screen)")
        }
    }
}

// A made-up MyRide file in the web page's format, with a few of everything the importer meets: a bus stop in the list,
// a retired stop, the three renamed routes, a station platform tap that matches a station, one that does not, a numbered
// validator and rows with no position. Nothing here is a real rider's trip.
enum SampleMyRide {
    static let header = "boarded_at,route,vehicle,latitude,longitude,stop_or_validator,product,media,result,trip_start,product_end,scan_id"

    static let stops = ImportStops(places: [
        StopPlace(id: "90001", name: "Colfax & Broadway", dir: "east", latitude: 39.7404, longitude: -104.9877,
                  ids: ["90001"], gates: [:], routes: ["15"], words: []),
        StopPlace(id: "90002", name: "Broadway Station", dir: "", latitude: 39.7352, longitude: -104.9877,
                  ids: ["90002"], gates: [:], routes: ["0"], words: []),
        StopPlace(id: "90003", name: "16th Street / Stout Station", dir: "", latitude: 39.7458, longitude: -104.9930,
                  ids: ["90003"], gates: [:], routes: [], words: [])
    ])

    private static func stamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = Denver.zone
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.string(from: date)
    }

    // Rows for yesterday and the day before, oldest first.
    static func csv(now: Date) -> String {
        func at(_ back: Int, _ minute: Int) -> String { stamp(Denver.date(on: Denver.addDays(now, -back), minuteOfDay: minute)) }
        let pass = "\"Made-up pass\r\nSecond line of the name\""
        func row(_ time: String, _ route: String, _ vehicle: String, _ lat: String, _ lon: String, _ stop: String, _ scan: String) -> String {
            [time, route, vehicle, lat, lon, stop, pass, "SMARTCARD", "NEW_FARE", "", "", scan].joined(separator: ",")
        }
        let rows = [
            row(at(2, 8 * 60 + 5), "15", "7001", "39.7404", "-104.9877", "90001", "10001"),
            row(at(2, 17 * 60 + 40), "400", "7002", "39.7352", "-104.9877", "90002", "10002"),
            row(at(1, 7 * 60 + 50), "18", "7003", "39.7500", "-104.9800", "90404", "10003"),
            row(at(1, 8 * 60 + 30), "", "16th Stout", "39.7458", "-104.9930", "", "10004"),
            row(at(1, 12 * 60 + 15), "350", "7004", "", "", "90001", "10005"),
            row(at(1, 17 * 60 + 5), "", "18th Stout", "", "", "", "10006"),
            row(at(1, 17 * 60 + 50), "", "TRE-VAL-0001", "", "", "", "10007"),
            row(at(1, 18 * 60 + 20), "232", "7005", "39.7600", "-104.9700", "90001", "10008")
        ]
        return ([header] + rows).joined(separator: "\r\n") + "\r\n"
    }
}

enum ImportGalleryPage { case preview, day, settings, format }

// The import page with a made-up file that is marked INCOMPLETE and already half here, a day of imported rides, the
// The Trip suggestions and alerts page with those rides imported, and the same page with the file format sheet open over them.
struct ImportGallery: View {
    let page: ImportGalleryPage
    @StateObject private var hub = RidesHub.sampleImport()
    @State private var sheetOpen = true

    var body: some View {
        NavigationStack {
            switch page {
            case .preview: ImportScreen(hub: hub)
            case .day: DayScreen(hub: hub, key: Denver.key(Denver.addDays(Date(), -1)))
            case .settings, .format: RidesSettingsScreen(hub: hub)
            }
        }
        .sheet(isPresented: Binding(get: { page == .format && sheetOpen }, set: { sheetOpen = $0 })) { FileFormatSheet() }
    }
}

extension RidesHub {
    // A hub whose rides are the made-up file's rides (so the day view has them) and whose import page shows the same file
    // as an offer, with two of its rides already here.
    static func sampleImport() -> RidesHub {
        let folder = FileManager.default.temporaryDirectory.appending(path: "rides-sample-import", directoryHint: .isDirectory)
        let store = RideStore(disk: RideDisk(folder: folder))
        var settings = AlertSettings()
        settings.keepRides = true
        let hub = RidesHub(store: store, settings: settings, observer: { _, _ in nil })
        let name = "rides-2026-12-30-INCOMPLETE.csv"
        if case .success(let file) = MyRideImport.read(text: SampleMyRide.csv(now: Date()), fileName: name, stops: SampleMyRide.stops) {
            store.seedForSamples(file.rides)
            var offerBook = RideBook()
            _ = offerBook.merge(imported: Array(file.rides.prefix(2)))
            hub.importState = .offer(ImportOffer(fileName: name, file: file, book: offerBook))
        }
        return hub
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
