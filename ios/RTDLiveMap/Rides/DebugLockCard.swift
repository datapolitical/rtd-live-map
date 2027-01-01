#if DEBUG
import SwiftUI
import ActivityKit

// Starts a real Live Activity from made-up data, so the Lock Screen check (ios/lock-screen.sh) can lock the simulator and
// look at the card the way iOS draws it. The gallery draws the same views inside the app, which can look fine while the
// Lock Screen does not. `-LockCardScenario NAME` opens a plain page that ends any activity left over and starts NAME;
// `-LockCardScenario update` instead moves the running activity's time by 30 seconds, as an update from the app would.
// `connection-plenty`, `-doubt`, `-left` and `-there` start the card of "Will I make my connection?" the same
// way. `connection-followed` follows a made-up vehicle by hand and then picks a made-up pair, with the app's own code (see
// below): the vehicle's card must give way to the pair's. `connection-silent` follows a made-up pair with the app's own code
// and a feed that stops answering (see below), and
// `connection-dead` and `dead-ride` start a card with a stale date 130 seconds ahead and nothing that will touch it again,
// for the check of what iOS does with a card whose app has been closed. Nothing here is a real vehicle, stop or rider.
enum LockCardScenario {
    static var requested: String? { UserDefaults.standard.string(forKey: "LockCardScenario") }

    static let longName = "Extraordinarily Long Boulevard & Northwest Something Parkway Station"

    // The names the check knows. Times are relative to `now`. Every report time is far in the future, so the card stays
    // current for the whole check, which waits many minutes between its looks at the countdown. (The probe sends the card
    // again whenever its minute changes, as the app does while it follows a vehicle in the background.)
    static func make(_ name: String, now: Date = Date()) -> (RideActivityAttributes, RideActivityState)? {
        func at(_ seconds: Double) -> Date { now.addingTimeInterval(seconds) }
        func attributes(_ label: String, to destination: String, rail: Bool = false) -> RideActivityAttributes {
            let paint = Paint(label)
            return RideActivityAttributes(kind: .vehicle, routeLabel: label, fillHex: paint.fill.rideHex, inkHex: paint.ink.rideHex,
                                          isRail: rail, destination: destination, stopName: "", vehicleId: "6142",
                                          tripId: "lockcard-sample", stopSequence: nil, scheduledStart: false, place: nil)
        }
        func live(_ seconds: Double, late: Double = 0, stop: String = "16th & California", away: Int? = 3) -> RideActivityState {
            RideActivityState(scheduled: at(seconds - late * 60), predicted: at(seconds), reportedAt: at(3000), basis: .live,
                              stopName: stop, role: .picked, stopsAway: away)
        }
        switch name {
        case "short":
            return (attributes("20", to: "Union Station"), live(590))
        case "later":
            // Sixteen minutes to go: the screen-off check stays under the card for about ten, so its last looks are at about
            // seven minutes (where the first bad readings were seen), and it never reaches "now".
            return (attributes("20", to: "Union Station"), live(960))
        case "long":
            return (attributes("20", to: longName),
                    live(590, stop: RideWords.shorten("Northwest Something Parkway & Extraordinarily Long Boulevard Station",
                                                      limit: RideWords.stopLimit)))
        case "late":
            return (attributes("20", to: "Colfax & Billings"), live(590, late: 5))
        case "train":
            return (attributes("A", to: "Denver Airport", rail: true), live(590, stop: "Union Station", away: 4))
        case "lastknown":
            return (attributes("20", to: "Colfax & Billings"),
                    RideActivityState(scheduled: at(360), predicted: at(420), reportedAt: at(-480), basis: .live,
                                      stopName: "16th & California", role: .picked, stopsAway: 3))
        case "handedoff":
            // A card the app ended itself for iOS to remove (RideActivities.handOff): nothing will update it, so it shows when the
            // vehicle is expected as a clock time and never minutes.
            var state = live(590, away: nil)
            state.handedOff = true
            return (attributes("20", to: "Union Station"), state)
        case "scheduled":
            return (attributes("20", to: "Colfax & Billings"),
                    RideActivityState(scheduled: at(660), predicted: nil, reportedAt: nil, basis: .scheduleOnly,
                                      stopName: "16th & California"))
        case "dead-ride":
            // Reported ten seconds from now, so its stale date (two minutes after the report) is 130 seconds ahead.
            return (attributes("20", to: "Union Station"),
                    RideActivityState(scheduled: at(720), predicted: at(720), reportedAt: at(10), basis: .live,
                                      stopName: "16th & California", role: .picked, stopsAway: 3))
        default:
            return nil
        }
    }
}

extension LockCardScenario {
    static func isConnection(_ name: String) -> Bool { name.hasPrefix("connection-") }

    // The pair the connection scenarios follow: made-up buses, 15 and 24, meeting at a made-up corner. Times are relative to
    // `now`. Reports are dated far in the future, so the cards that are meant to be current stay current for the whole
    // check. The card that says "Not updated" is not made here: the app has to say that itself (`connection-silent`).
    static func makeConnection(_ name: String, now: Date = Date()) -> (ConnectionActivityAttributes, ConnectionActivityState)? {
        func at(_ seconds: Double) -> Double { now.addingTimeInterval(seconds).timeIntervalSince1970 }
        let first = Paint("15")
        let second = Paint("24")
        let info = ConnectionInfo(mineTrip: "100", theirsTrip: "200", mineRoute: "15", mineFill: first.fill.rideHex,
                                  mineInk: first.ink.rideHex, mineRail: false, theirsRoute: "24", theirsFill: second.fill.rideHex,
                                  theirsInk: second.ink.rideHex, theirsRail: false, stopName: "Colfax & York", gate: "", walk: 120)
        let fresh = now.addingTimeInterval(3000)
        let state: ConnectionActivityState
        switch name {
        case "connection-plenty":       // 4 minutes to get there, the 24 leaves 8 minutes later, 2 of them walking: 6 to spare
            state = ConnectionActivityState(state: .coming, arrive: at(240), leave: at(720), reportedAt: fresh)
        case "connection-doubt":        // the 24 leaves 2.5 minutes after it gets there, 2 of them walking: no time to spare
            state = ConnectionActivityState(state: .coming, arrive: at(240), leave: at(390), reportedAt: fresh)
        case "connection-dead":         // reported ten seconds from now: its stale date is 130 seconds ahead; nothing touches it again
            state = ConnectionActivityState(state: .coming, arrive: at(240), leave: at(720), reportedAt: now.addingTimeInterval(10))
        case "connection-left":
            state = ConnectionActivityState(state: .left, arrive: at(-120), leave: at(-60), reportedAt: fresh)
        case "connection-there":        // "You're there": the 24 leaves in 6 minutes (the line is plain text, as old as the update)
            state = ConnectionActivityState(state: .there, arrive: at(-60), leave: at(400), reportedAt: fresh)
        default:
            return nil
        }
        return (ConnectionActivityAttributes(info: info), state)
    }
}

extension LockCardScenario {
    // The pair "connection-silent" follows: made-up buses 15 and 24 at a made-up corner, the 24 leaving eight minutes after the
    // 15 gets there (two of them walking: 6 to spare), both a quarter of an hour away, so the card says "You should make it" for
    // as long as it is true. Made-up stop ids: nothing here is a real stop.
    static func makeSilent(now: Date) -> (ConnectionPair, ConnectionInfo) {
        let arrive = now.timeIntervalSince1970 + 900
        let pair = ConnectionPair(mine: ConnectionBus(trip: "100", route: "15", head: "Aurora"),
                                  theirs: ConnectionBus(trip: "200", route: "24", head: "University"),
                                  at: PairStop(stopId: "lockcard-a", stopName: "Colfax & York", latitude: 39.74, longitude: -104.96),
                                  to: PairTo(stopId: "lockcard-b", latitude: 39.74, longitude: -104.96),
                                  walk: 120, arrive: arrive, leave: arrive + 480)
        let first = Paint("15")
        let second = Paint("24")
        let info = ConnectionInfo(mineTrip: "100", theirsTrip: "200", mineRoute: "15", mineFill: first.fill.rideHex,
                                  mineInk: first.ink.rideHex, mineRail: false, theirsRoute: "24", theirsFill: second.fill.rideHex,
                                  theirsInk: second.ink.rideHex, theirsRail: false, stopName: "Colfax & York", gate: "", walk: 120)
        return (pair, info)
    }
}

struct LockCardProbe: View {
    let name: String
    @State private var status = "starting"

    var body: some View {
        VStack(spacing: 12) {
            Text("Lock Screen check").font(.title2.bold())
            Text(status).accessibilityIdentifier("lockcard.status")
        }
        .task { status = await Self.start(name) }
    }

    // The words the check reads back: "started NAME due SECONDS" (the time the card counts to, as seconds since 1970), so
    // the check compares what the screen says with the app's own time and not with a guess about when the test began.
    @MainActor
    static func start(_ name: String) async -> String {
        if name == "update" { return await update() }
        if name == "connection-silent" { return await startSilent() }
        if name == "connection-followed" { return await startFollowed() }
        if LockCardScenario.isConnection(name) { return await startConnection(name) }
        if name == "dead-ride" { return await startDeadRide() }
        guard let (attributes, state) = LockCardScenario.make(name) else { return "unknown scenario \(name)" }
        await endAll()
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return "failed: Live Activities are off" }
        do {
            // No stale date: the check wants the card to keep counting down while nothing updates it.
            _ = try Activity.request(attributes: attributes, content: ActivityContent(state: state, staleDate: nil), pushType: nil)
            keepMinutesRight()
            return "started \(name)" + dueWords(state)
        } catch {
            return "failed: \(error.localizedDescription)"
        }
    }

    // The card of "Will I make my connection?": one Live Activity, started from made-up buses.
    @MainActor
    static func startConnection(_ name: String) async -> String {
        guard let (attributes, state) = LockCardScenario.makeConnection(name) else { return "unknown scenario \(name)" }
        await endAll()
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return "failed: Live Activities are off" }
        do {
            // The stale date is the one the app gives it: two minutes after the report.
            _ = try Activity.request(attributes: attributes, content: ActivityContent(state: state, staleDate: state.staleDate),
                                     pushType: nil)
            return "started \(name)" + staleWords(state.staleDate)
        } catch {
            return "failed: \(error.localizedDescription)"
        }
    }

    // A followed ride's card the way it is when the app that started it has been closed: its stale date is 130 seconds ahead (two
    // minutes after the report, as the app gives it) and nothing sends it again, not even the minute ticker the other
    // scenarios run.
    @MainActor
    static func startDeadRide() async -> String {
        guard let (attributes, state) = LockCardScenario.make("dead-ride") else { return "unknown scenario dead-ride" }
        await endAll()
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return "failed: Live Activities are off" }
        do {
            _ = try Activity.request(attributes: attributes, content: ActivityContent(state: state, staleDate: state.staleDate),
                                     pushType: nil)
            return "started dead-ride" + staleWords(state.staleDate)
        } catch {
            return "failed: \(error.localizedDescription)"
        }
    }

    private static func staleWords(_ date: Date?) -> String {
        guard let date else { return "" }
        return " stale \(String(format: "%.1f", date.timeIntervalSince1970))"
    }

    // "connection-silent": the card of a made-up pair is started and kept by the app's own code (ConnectionActivities, with its
    // own ConnectionBackground), given a made-up relay feed that answers for the first 30 seconds and then never again: the
    // request is asked and does not come back. The probe never sends or changes the card after that; it only writes to
    // ticks.log what the card the system holds says. So when that card says "Not updated" it is the app's code that put it
    // there, about two minutes and ten seconds at most after the last answer.
    private final class SilentLog: @unchecked Sendable {
        var lastAnswer: Date?
    }

    static let silentAnswersFor: TimeInterval = 30
    @MainActor private static var followed: ConnectionActivities?
    @MainActor private static var watching: Task<Void, Never>?
    @MainActor private static var observers: [NSObjectProtocol] = []

    @MainActor
    static func startSilent() async -> String {
        await endAll()
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return "failed: Live Activities are off" }
        watching?.cancel()
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers = []
        let began = Date()
        let (made, info) = LockCardScenario.makeSilent(now: began)
        let log = SilentLog()
        let diagnostics = Diagnostics()
        let feed: ([String]) async -> CardFeed.Answer? = { _ in
            guard Date().timeIntervalSince(began) < LockCardProbe.silentAnswersFor else {
                tickNote("feed: asked, and the request never comes back")
                try? await Task.sleep(for: .seconds(3600))
                return nil
            }
            log.lastAnswer = Date()
            tickNote("feed: answered")
            let at = Date().timeIntervalSince1970
            return CardFeed.Answer(at: at, feed: at - 5, stops: [
                made.at.stopId: CardFeed.Answer.Stop(times: [(trip: made.mine.trip, seconds: made.arrive, route: made.mine.route)], skipped: []),
                made.to.stopId: CardFeed.Answer.Stop(times: [(trip: made.theirs.trip, seconds: made.leave, route: made.theirs.route)], skipped: [])
            ])
        }
        // The permission is given as granted: the simulator's own location permission is not what is being checked here.
        let cards = ConnectionActivities(location: RiderLocation(), diagnostics: diagnostics,
                                         defaults: UserDefaults(suiteName: "lockcard-silent-" + UUID().uuidString) ?? .standard,
                                         vehicleCardUp: { false }, endVehicleCard: {}, allowed: { true }, feed: feed)
        followed = cards
        log.lastAnswer = began
        cards.setForeground(true)
        cards.sync(ConnectionCardInput(pair: made, now: ConnectionActivityPolicy.pickedNow(made), answeredAt: began, info: info))
        guard Activity<ConnectionActivityAttributes>.activities.first != nil else { return "failed: the app's own code did not start the card" }
        tickNote("connection-silent: card started by the app's own code")
        // Foreground and background, as the app tells its card.
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in cards.setForeground(false); tickNote("app hidden: the app looks for answers by itself now") }
        })
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            Task { @MainActor in cards.setForeground(true); tickNote("app in front") }
        })
        // Watches the card the system holds, once a second, and says when it changes. Sends nothing.
        watching = Task { @MainActor in
            var said = false
            var seen = ""
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard let held = Activity<ConnectionActivityAttributes>.activities.first else { continue }
                let kind = String(describing: held.activityState)
                if kind != seen { seen = kind; tickNote("the card is \(kind)") }
                let says = held.content.state.notUpdated
                if says, !said {
                    said = true
                    let since = log.lastAnswer.map { Int(Date().timeIntervalSince($0)) } ?? -1
                    let byApp = diagnostics.follows.contains { $0.contains("Not updated sent by the app") }
                    tickNote("the card says Not updated, \(since) s after the last answer, sent by the app: \(byApp ? "yes" : "no")")
                }
                if !says { said = false }
            }
        }
        return "started connection-silent"
    }

    // "connection-followed": a normal launch (nothing kept), a vehicle followed by hand (its card is on the Lock Screen), and then
    // a pair picked in "Will I make my connection?", all by the app's own code: RideActivities for the vehicle, ConnectionModel
    // and ConnectionActivities for the pair. The vehicle's card must be gone and the pair's card up. Made-up buses, stops
    // and relay answers: the model has no network and the feed never answers.
    @MainActor private static var pickedModel: ConnectionModel?
    @MainActor private static var pickedCards: ConnectionActivities?
    @MainActor private static var pickedRides: RideActivities?
    @MainActor private static var pickedWorld: (live: LiveModel, browse: BrowseModel)?

    @MainActor
    static func startFollowed() async -> String {
        await endAll()
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return "failed: Live Activities are off" }
        guard let (attributes, state) = LockCardScenario.make("short") else { return "failed: no vehicle card to follow" }
        let rides = RideActivities()
        if let words = rides.start(attributes, state: state) { return "failed: the vehicle's card did not start: \(words)" }
        guard rides.followed != nil, !Activity<RideActivityAttributes>.activities.isEmpty else {
            return "failed: the vehicle is not followed"
        }
        let suite = "lockcard-followed-" + UUID().uuidString
        let defaults = UserDefaults(suiteName: suite) ?? .standard
        let cards = ConnectionActivities(location: RiderLocation(), diagnostics: Diagnostics(), defaults: defaults,
                                         vehicleCardUp: { rides.followed != nil },
                                         handCardUp: { AutomaticCards.replacesConnection(followed: rides.followed) },
                                         endVehicleCard: { rides.stop() }, allowed: { true },
                                         feed: { _ in
                                             try? await Task.sleep(for: .seconds(3600))
                                             return nil
                                         })
        let connection = ConnectionModel(store: ConnectionStore(defaults: defaults))
        let world = LiveModel.example()
        let site = SiteData()
        site.stops = .ready(SampleConnection.stopsFile())
        site.near = .ready(SampleConnection.near())
        let around = BrowseModel(live: world, site: site, store: defaults)
        connection.useCards(cards)
        connection.attach(live: world, browse: around)       // the app opens: no pair kept
        pickedRides = rides
        pickedCards = cards
        pickedModel = connection
        pickedWorld = (world, around)
        let (made, _) = LockCardScenario.makeSilent(now: Date())
        connection.startFollowing(made)                      // the rider picks the pair
        guard Activity<ConnectionActivityAttributes>.activities.first != nil else {
            return "failed: the pair's card did not start after a vehicle was followed by hand"
        }
        guard rides.followed == nil else { return "failed: the vehicle is still followed" }
        return "started connection-followed"
    }

    // Anything left from an earlier scenario, of either kind.
    @MainActor
    private static func endAll() async {
        for old in Activity<RideActivityAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
        for old in Activity<ConnectionActivityAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
    }

    // What the app does when RTD sends a new answer: the same activity, a time 30 seconds later, a new report time.
    @MainActor
    static func update() async -> String {
        guard let activity = Activity<RideActivityAttributes>.activities.first else { return "failed: no activity to update" }
        var state = activity.content.state
        state.scheduled = state.scheduled?.addingTimeInterval(30)
        state.predicted = state.predicted?.addingTimeInterval(30)
        state.reportedAt = Date().addingTimeInterval(3000)
        await activity.update(ActivityContent(state: state, staleDate: nil))
        keepMinutesRight()
        return "updated" + dueWords(state)
    }

    // What the app does while it runs in the background: the card's minutes are plain text, so the card is sent again as soon
    // as the minute it reads changes, even with nothing new from RTD (RideActivities.refreshMinutes). The probe looks every ten
    // seconds and writes each look to ticks.log in the check's folder, so the check can say whether the probe kept running
    // while the screen was off.
    @MainActor private static var ticker: Task<Void, Never>?
    @MainActor private static var lastSent = Date()
    // What keeps the app running with the phone locked is coarse background location (BackgroundFollow). The probe asks for the
    // same, with the permission ios/lock-screen.sh gave the simulator beforehand; without it the timer below is all there is.
    @MainActor private static var location: RiderLocation?

    @MainActor
    static func keepMinutesRight() {
        lastSent = Date()
        tickNote("card sent")
        if location == nil { location = RiderLocation() }
        location?.startBackground()
        tickNote("background location: " + (location?.backgroundOn == true ? "on" : "not allowed"))
        guard ticker == nil else { return }
        ticker = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(10))
                guard let activity = Activity<RideActivityAttributes>.activities.first else { continue }
                let state = activity.content.state
                let now = Date()
                if FollowPolicy.minuteChanged(state, since: lastSent, now: now) {
                    lastSent = now
                    await activity.update(ActivityContent(state: state, staleDate: nil))
                    tickNote("tick: minute changed, card sent again")
                } else {
                    tickNote("tick: same minute")
                }
            }
        }
    }

    private static func tickNote(_ line: String) {
        guard let folder = ProcessInfo.processInfo.environment["LOCKCARD_OUT"] else { return }
        let entry = "\(ISO8601DateFormatter().string(from: Date())) \(line)\n"
        let path = folder + "/ticks.log"
        if let handle = FileHandle(forWritingAtPath: path) {
            handle.seekToEndOfFile()
            handle.write(Data(entry.utf8))
            try? handle.close()
        } else {
            try? entry.write(toFile: path, atomically: true, encoding: .utf8)
        }
    }

    private static func dueWords(_ state: RideActivityState) -> String {
        guard let due = state.predicted else { return "" }
        return " due \(String(format: "%.1f", due.timeIntervalSince1970))"
    }
}
#endif
