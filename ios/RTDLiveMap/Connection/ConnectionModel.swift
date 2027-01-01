import Foundation
import Combine
import CoreLocation
import UIKit

// "Will I make my connection?": which bus the rider is on, which one they want to catch, and from then on one card that
// follows both. The rules are in ConnectionLogic.swift and the words in ConnectionWords.swift; this is the flow of
// public/connection-ui.mjs. The times come from the relay's stop feed, asked for the two stops only, about every ten
// seconds while the app is open. What is kept on the phone is the pair, nothing else, and it is deleted when the rider
// closes the card or it is over. Nothing is sent anywhere but the stop ids to the relay.
@MainActor
final class ConnectionModel: ObservableObject {
    enum Stage: Equatable { case idle, mine, theirs, watch }

    @Published private(set) var stage = Stage.idle
    @Published private(set) var near: [Vehicle] = []           // the ones beside the rider, to say which they are on
    @Published private(set) var located = false
    @Published private(set) var mine: ConnectionBus?
    @Published private(set) var guessed = false                // the one bus beside them was taken for theirs
    @Published private(set) var route: String?                 // the route picked to narrow the list
    @Published private(set) var routes: [String] = []
    @Published private(set) var list = CatchList.looking
    @Published private(set) var notice = ""
    @Published private(set) var pair: ConnectionPair?
    @Published private(set) var now: ConnectionNow?
    @Published private(set) var next: NextBus?
    @Published private(set) var reporting = true               // the other bus is on the map
    @Published private(set) var moved = false                  // the map was moved off the two buses by hand
    @Published private(set) var late = false                   // no live times for a while
    @Published private(set) var command: MapCommand?
    @Published private(set) var cardNote: String?              // why the Lock Screen card is not doing its job, when it is not
    @Published private(set) var cardOffer = false              // no Lock Screen card is up and one could be: "Show it"

    private(set) var message: StopsMessage?
    private var mineId: String?
    private var theirsId: String?
    private var wanted: (bus: ConnectionBus, id: String)?      // a bus tapped on the map, waiting for its stops
    private var reach: [Reach] = []
    private weak var live: LiveModel?
    private weak var browse: BrowseModel?
    private var store = ConnectionStore()
    private var listFeed: ArrivalFeed?
    private var watchFeed: ArrivalFeed?
    private var ticker: Task<Void, Never>?
    private var bag = Set<AnyCancellable>()
    private var active = false
    private var attached = false
    private var announcer = ConnectionAnnouncer()
    private var leftSince: Double?
    private var lastAnswer = Date()
    private var answeredAt: Date?                              // when the relay last answered about the pair (for the Lock Screen card)
    private var cards: ConnectionCards?
    private var lastFit = 0.0
    private var lastAsk = 0.0
    private var nowMs: Double { Date().timeIntervalSince1970 * 1000 }
    #if DEBUG
    var sample: ((Double) -> StopsMessage)?                    // the screenshots: made-up answers, no network
    #endif

    init(store: ConnectionStore = ConnectionStore()) {
        self.store = store
    }

    // MARK: Setting up

    // The Lock Screen card (a Live Activity) that follows the pair. Set before `attach`; nil where there is none (previews, tests).
    func useCards(_ value: ConnectionCards?) {
        cards = value
        value?.note = { [weak self] words in self?.cardNote = words }
        value?.offer = { [weak self] on in self?.cardOffer = on }
    }

    // The app went to the background (not just covered): with nothing keeping it running, the card is ended for iOS to remove.
    func wentToBackground() { cards?.wentToBackground() }

    // The rider followed a vehicle: its card replaces this one; the pair itself is still followed here.
    func vehicleCardStarted() { cards?.vehicleCardStarted() }

    // "Show it": the card is put up now (a vehicle's card that is up makes way for it, as when a pair is picked).
    func showOnLockScreen() {
        cards?.showCard()
        pairChanged()
    }

    func attach(live: LiveModel, browse: BrowseModel) {
        guard !attached else { return }
        attached = true
        self.live = live
        self.browse = browse
        let asking = ArrivalFeed { [weak self] message in self?.receivedList(message) }
        let following = ArrivalFeed { [weak self] message in self?.receivedWatch(message) }
        asking.offline = live.link == .example
        following.offline = live.link == .example
        listFeed = asking
        watchFeed = following
        live.$connectionStops.receive(on: DispatchQueue.main).sink { [weak self] _ in self?.recompute() }.store(in: &bag)
        browse.site.$near.receive(on: DispatchQueue.main).sink { [weak self] _ in self?.recompute() }.store(in: &bag)
        browse.site.$stops.receive(on: DispatchQueue.main).sink { [weak self] _ in self?.recompute() }.store(in: &bag)
        restore()
        if active { start() }
    }

    // A pair the phone kept comes straight back: the two buses with new times, as long as it is not past keeping.
    private func restore() {
        guard stage == .idle else { return }
        guard let kept = store.load(nowMs: nowMs) else {
            // Nothing kept, nothing followed: what an earlier run left of the card (one still up, a swiped or a finished pair) is
            // settled now, so that the first thing the rider does, picking a pair, is a pick and not a relaunch.
            pairChanged()
            return
        }
        pair = kept
        mine = kept.mine
        stage = .watch
        now = Connection.connectionNow(kept, nil, nowMs: nowMs)
        lastAnswer = Date()
        pairChanged()
    }

    // The app is in front (or not). In the background nothing is asked for; coming back goes straight to the two buses.
    func setActive(_ on: Bool) {
        guard on != active else { return }
        active = on
        cards?.setForeground(on)
        guard attached else { return }
        if on { start() } else { pause() }
    }

    private func start() {
        switch stage {
        case .watch:
            guard let pair else { return }
            if nowMs / 1000 >= max(pair.arrive, pair.leave) + Connection.keptForS { close(); return }
            message = nil
            moved = false
            lastAnswer = Date()
            now = Connection.connectionNow(pair, nil, nowMs: nowMs)
            watchStops(pair)
            askTrips(pair, refresh: true)
            fit(force: true)
        case .theirs:
            if let mine { live?.requestConnectionTrip(mine.trip, refresh: true) }
            lastAnswer = Date()
            recompute()
        case .mine, .idle:
            break
        }
        startTicker()
    }

    private func pause() {
        ticker?.cancel()
        ticker = nil
        listFeed?.stop()
        watchFeed?.stop()
    }

    private func startTicker() {
        ticker?.cancel()
        guard stage != .idle else { ticker = nil; return }
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                guard let self else { return }
                self.tick()
            }
        }
    }

    // MARK: Which bus are you on

    // Opens the question, or goes straight on with a vehicle that is known to be the one (the card's button).
    func begin(with vehicle: Vehicle? = nil) {
        guard let live, let browse else { return }
        live.select(nil)
        browse.clearRoute(restore: false)
        browse.closeStop()
        browse.clearDeparturePick()
        endFollowing()
        notice = ""
        route = nil
        routes = []
        list = .looking
        guessed = false
        moved = false
        wanted = nil
        if let vehicle {
            if let bus = Connection.busOf(vehicle, rail: isRail(vehicle)) {
                enterTheirs(bus, id: vehicle.id, guessed: false)
                return
            }
            notice = "That one has no trip, so its stops aren't known."
        }
        stage = .mine
        located = browse.rider != nil
        near = nearby()
        // With a position already known and exactly one bus beside them, that is theirs (and they can say it is not).
        if vehicle == nil, near.count == 1, let only = near.first, let bus = Connection.busOf(only, rail: isRail(only)) {
            enterTheirs(bus, id: only.id, guessed: true)
            return
        }
        if active { startTicker() }
    }

    func chooseMine(_ vehicle: Vehicle) {
        guard let bus = Connection.busOf(vehicle, rail: isRail(vehicle)) else {
            notice = "That one has no trip, so its stops aren't known."
            return
        }
        enterTheirs(bus, id: vehicle.id, guessed: false)
    }

    // "Not your bus?": back to the question.
    func notYours() {
        guard stage == .theirs else { return }
        listFeed?.stop()
        stage = .mine
        guessed = false
        mine = nil
        notice = ""
        located = browse?.rider != nil
        near = nearby().filter { $0.id != mineId }
        mineId = nil
        live?.forgetConnectionTrips()
    }

    private func nearby() -> [Vehicle] {
        guard let fix = browse?.rider, let fleet = live?.fleet else { return [] }
        return Connection.nearVehicles(Array(fleet.vehicles.values), at: fix, nowMs: nowMs)
    }

    private func isRail(_ vehicle: Vehicle) -> Bool { live?.fleet?.route(vehicle.line).isRail ?? false }

    func route(_ id: String) -> Route {
        live?.fleet?.route(id) ?? Route(label: id, name: "", isRail: false, colorKey: id)
    }

    // MARK: Which one to catch

    private func enterTheirs(_ bus: ConnectionBus, id: String?, guessed: Bool) {
        mine = bus
        mineId = id
        self.guessed = guessed
        stage = .theirs
        route = nil
        routes = []
        list = .looking
        wanted = nil
        notice = ""
        message = nil
        lastAnswer = Date()
        live?.forgetConnectionTrips(except: [bus.trip])
        live?.requestConnectionTrip(bus.trip)
        lastAsk = Date().timeIntervalSince1970
        browse?.site.needStops()
        browse?.site.needNear()
        if active { startTicker() }
        recompute()
    }

    // A route's button on the card: only that route's, and again to let go.
    func chooseRoute(_ name: String?) {
        route = route == name ? nil : name
        list = .looking
        listFeed?.stop()
        message = nil
        lastAnswer = Date()
        recompute()
    }

    // The list of what can be caught, again, from what is known now.
    private func recompute() {
        guard stage == .theirs, let mine, let live, let site = browse?.site else { return }
        guard let own = live.connectionStops[mine.trip] else {
            list = lateForList ? .unavailable : .looking
            return
        }
        let ms = nowMs
        // The web's words: no answer at all is one thing, an answer with nothing left ahead another.
        if own.isEmpty {
            list = .problem(live.connectionFailed.contains(mine.trip) ? "Couldn't load your stops right now." : "RTD publishes no stops for this one.")
            listFeed?.stop()
            return
        }
        let ahead = Connection.stopsAhead(own, nowMs: ms)
        if ahead.isEmpty {
            list = .problem("RTD lists no more stops for this \(mine.rail ? "train" : "bus").")
            listFeed?.stop()
            return
        }
        let file: NearFile
        switch site.near {
        case .ready(let value): file = value
        case .failed: list = .problem("Couldn't load RTD's stops right now."); return
        default: list = .looking; return
        }
        reach = Connection.connectingStops(ahead: ahead, places: file.places, routes: file.routes, own: mine.route)
        if reach.isEmpty {
            list = .problem("Nothing else stops near the stops you have left.")
            listFeed?.stop()
            return
        }
        listFeed?.watch(Connection.idsToWatch(reach, route: route))
        if let wanted {
            tryWanted(wanted.bus, id: wanted.id, ahead: ahead, site: site)
            return
        }
        guard let stopsFile = site.stops.value else {
            list = site.stops.failed ? .problem("Couldn't load RTD's stops right now.") : .looking
            return
        }
        let everyone: [Vehicle] = live.fleet.map { Array($0.vehicles.values) } ?? []
        let trips = Set(everyone.filter { !$0.uncertain && !$0.trip.isEmpty }.map { $0.trip })
        let found = Connection.connections(reach: reach, message: message, nowMs: ms, stops: stopsFile, trip: mine.trip,
                                           route: route, liveTrips: trips)
        guard let found else {
            list = lateForList ? .unavailable : .looking
            return
        }
        lastAnswer = Date()
        list = .groups(found)
        if route == nil {
            let coming = Set(found.map(\.route))
            var names: [String] = []
            for r in reach where coming.contains(r.route) && !names.contains(r.route) { names.append(r.route) }
            routes = Connection.inRouteOrder(names)     // number order for the buttons, however the routes were reached
        }
    }

    private var lateForList: Bool { Date().timeIntervalSince(lastAnswer) > Connection.waitS }

    // A bus the rider tapped on the map instead: where it meets their own.
    private func tryWanted(_ bus: ConnectionBus, id: String, ahead: [StopAhead], site: SiteData) {
        guard let live else { return }
        guard let theirStops = live.connectionStops[bus.trip] else {
            notice = "Looking for where the \(bus.route) meets your bus…"
            return
        }
        if theirStops.isEmpty {
            notice = "Couldn't load that one's stops right now."
            wanted = nil
            return
        }
        let closed = site.stops.value?.tripOf(bus.trip)?.closed ?? []
        guard let meeting = Connection.meetingOf(ahead, Connection.stopsAhead(theirStops, nowMs: nowMs), closed: closed),
              let mine else {
            notice = "The \(bus.route) doesn't come near your stops from here."
            wanted = nil
            return
        }
        let gate = site.stops.value?.place(forStop: meeting.to.stopId)?.gates[meeting.to.stopId] ?? ""
        let made = ConnectionPair(
            mine: mine, theirs: bus,
            at: PairStop(stopId: meeting.stop.stopId, stopName: meeting.stop.stopName.isEmpty ? "your stop" : meeting.stop.stopName,
                         latitude: meeting.stop.latitude, longitude: meeting.stop.longitude),
            to: PairTo(stopId: meeting.to.stopId, latitude: meeting.to.latitude, longitude: meeting.to.longitude, station: false, gate: gate),
            walk: meeting.walk, arrive: meeting.stop.eta, leave: meeting.to.departure ?? meeting.to.eta)
        theirsId = id
        startFollowing(made)
    }

    // A row of the list.
    func pick(trip: String) {
        guard stage == .theirs, let mine, case .groups(let groups) = list else { return }
        for group in groups {
            guard let dep = group.deps.first(where: { $0.trip == trip }) else { continue }
            let gate = browse?.site.stops.value?.place(forStop: dep.stopId)?.gates[dep.stopId] ?? ""
            let made = ConnectionPair(
                mine: mine, theirs: ConnectionBus(trip: dep.trip, route: dep.route, head: dep.head),
                at: PairStop(stopId: dep.stop.stopId, stopName: dep.stop.stopName.isEmpty ? "your stop" : dep.stop.stopName,
                             latitude: dep.stop.latitude, longitude: dep.stop.longitude),
                to: PairTo(stopId: dep.stopId, latitude: dep.place.latitude, longitude: dep.place.longitude,
                           station: dep.place.ids.count > 2, gate: gate),
                walk: dep.walk, arrive: dep.stop.eta, leave: dep.time)
            theirsId = nil
            startFollowing(made)
            return
        }
    }

    // A bus tapped on the map. True when it answered the question on the card, so its own card does not open.
    func picked(_ id: String) -> Bool {
        guard stage != .idle, let vehicle = live?.fleet?.vehicles[id] else { return false }
        switch stage {
        case .idle:
            return false
        case .mine:
            chooseMine(vehicle)
            return true
        case .theirs:
            guard let mine else { return true }
            guard let bus = Connection.busOf(vehicle, rail: isRail(vehicle)) else {
                notice = "That one has no trip, so its stops aren't known."
                return true
            }
            if bus.trip == mine.trip {
                notice = "That's the one you're on. Tap the one you want to catch."
                return true
            }
            wanted = (bus, id)
            notice = "Looking for where the \(bus.route) meets your bus…"
            live?.requestConnectionTrip(bus.trip)
            recompute()
            return true
        case .watch:
            guard let pair else { return false }
            return vehicle.trip == pair.mine.trip || vehicle.trip == pair.theirs.trip
        }
    }

    // MARK: Following both

    func startFollowing(_ made: ConnectionPair) {
        listFeed?.stop()
        wanted = nil
        notice = ""
        pair = made
        mine = made.mine
        stage = .watch
        message = nil
        now = Connection.connectionNow(made, nil, nowMs: nowMs)
        next = nil
        moved = false
        late = false
        leftSince = nil
        lastAnswer = Date()
        announcer.reset()
        answeredAt = Date()
        store.save(made)
        live?.forgetConnectionTrips(except: [made.mine.trip, made.theirs.trip])
        askTrips(made, refresh: false)
        watchStops(made)
        fit(force: true)
        if active { startTicker() }
        pairChanged()
    }

    private func watchStops(_ made: ConnectionPair) {
        var ids = [made.at.stopId]
        if made.to.stopId != made.at.stopId { ids.append(made.to.stopId) }
        watchFeed?.stop()
        watchFeed?.watch(ids)
    }

    private func askTrips(_ made: ConnectionPair, refresh: Bool) {
        live?.requestConnectionTrip(made.mine.trip, refresh: refresh)
        live?.requestConnectionTrip(made.theirs.trip, refresh: refresh)
        lastAsk = Date().timeIntervalSince1970
    }

    private func receivedWatch(_ incoming: StopsMessage) {
        guard stage == .watch else { return }
        message = incoming
        update()
    }

    private func receivedList(_ incoming: StopsMessage) {
        guard stage == .theirs else { return }
        message = incoming
        recompute()
    }

    func tick() {
        #if DEBUG
        if let sample { message = sample(nowMs) }
        #endif
        switch stage {
        case .idle:
            break
        case .mine:
            near = nearby()
            located = browse?.rider != nil
        case .theirs:
            let t = Date().timeIntervalSince1970
            if t - lastAsk >= 20, let mine {
                lastAsk = t
                live?.requestConnectionTrip(mine.trip, refresh: true)
                if let wanted { live?.requestConnectionTrip(wanted.bus.trip, refresh: true) }
            }
            recompute()
        case .watch:
            let t = Date().timeIntervalSince1970
            if t - lastAsk >= 30, let pair { askTrips(pair, refresh: true) }
            update()
        }
    }

    // Once every couple of seconds and with every answer: where the pair stands.
    private func update() {
        guard var current = pair else { return }
        let ms = nowMs
        let answer = Connection.connectionNow(current, message, nowMs: ms)
        if answer.state != .waiting {
            lastAnswer = Date()
            answeredAt = Date(timeIntervalSince1970: (message?.receivedAt ?? ms) / 1000)
        }
        let isLate = answer.state == .waiting && Date().timeIntervalSince(lastAnswer) > Connection.waitS
        if isLate != late { late = isLate }
        // The times last known are what a restart comes back to.
        if (answer.state == .coming || answer.state == .there), answer.arrive != current.arrive || answer.leave != current.leave {
            current.arrive = answer.arrive
            current.leave = answer.leave
            pair = current
            store.save(current)
        }
        if now != answer { now = answer }
        if answer.state == .left {
            if leftSince == nil { leftSince = ms / 1000 }
            if let since = leftSince, ms / 1000 - since >= Connection.overS { close(); return }
        } else {
            leftSince = nil
        }
        let upcoming = answer.state == .coming ? Connection.nextAfter(current, message, nowMs: ms, stops: browse?.site.stops.value) : nil
        if upcoming != next { next = upcoming }
        keepIds()
        let card = ConnectionWords.watch(pair: current, now: answer, next: next, reporting: reporting, late: isLate, moved: moved)
        if announcer.hear(card.word, settled: !(answer.state == .waiting && !isLate)) {
            let sub = card.sub.isEmpty ? "" : ". \(card.sub)"
            UIAccessibility.post(notification: .announcement, argument: card.word + sub)
        }
        if !moved, answer.state != .left, let view = browse?.view {
            let outside = focusPoints().contains { !view.contains(latitude: $0.latitude, longitude: $0.longitude) }
            if outside { fit(force: false) }
        }
        pairChanged()
    }

    // Which vehicle each followed trip is now. The id of the vehicle is only where to look first.
    private func keepIds() {
        guard let pair, let vehicles = live?.fleet?.vehicles else { return }
        let a = Connection.followed(trip: pair.mine.trip, hint: mineId, in: vehicles)?.id
        let b = Connection.followed(trip: pair.theirs.trip, hint: theirsId, in: vehicles)?.id
        if a != mineId { mineId = a }
        if b != theirsId { theirsId = b }
        let on = b != nil
        if on != reporting { reporting = on }
    }

    // MARK: Changing or ending it

    // "Change": the other bus again, from the same bus.
    func change() {
        guard let bus = pair?.mine ?? mine else { return }
        let id = mineId
        endFollowing()
        enterTheirs(bus, id: id, guessed: false)
    }

    // The next bus of the same line, from the button that offers it: the same stop, the other time.
    func followNext(_ upcoming: NextBus) {
        guard var current = pair, stage == .watch else { return }
        current.theirs.trip = upcoming.trip
        current.leave = upcoming.time
        pair = current
        theirsId = nil
        store.save(current)
        askTrips(current, refresh: false)
        announcer.reset()
        update()
    }

    // The Lock Screen card was tapped: the two buses, wherever the map was left.
    func opened(mine: String, theirs: String) {
        guard let pair, pair.mine.trip == mine, pair.theirs.trip == theirs else { return }
        showBoth()
    }

    func showBoth() {
        moved = false
        fit(force: true)
    }

    func close() {
        endFollowing()
        listFeed?.stop()
        wanted = nil
        mine = nil
        mineId = nil
        route = nil
        routes = []
        notice = ""
        near = []
        stage = .idle
        ticker?.cancel()
        ticker = nil
        live?.forgetConnectionTrips()
        pairChanged()
    }

    // What is kept and followed goes: the pair on the phone, the feed, the times.
    private func endFollowing() {
        let had = pair != nil
        pair = nil
        now = nil
        next = nil
        late = false
        message = nil
        leftSince = nil
        answeredAt = nil
        announcer.reset()
        store.clear()
        watchFeed?.stop()
        theirsId = nil
        if had { pairChanged() }
    }

    // The Lock Screen card follows the pair: it starts when one is picked, is updated with every answer and ends when the pair
    // is closed or changed or the other bus has left (see ConnectionActivities).
    private func pairChanged() {
        guard let cards else { return }
        var info: ConnectionInfo?
        if let pair { info = ConnectionActivityPolicy.info(pair: pair, mine: route(pair.mine.route), theirs: route(pair.theirs.route)) }
        cards.sync(ConnectionCardInput(pair: pair, now: now, answeredAt: answeredAt, info: info))
    }

    // MARK: The map

    // The map's hand has moved it: "Show both" comes back.
    func handMoved() {
        if stage == .watch, focusing, !moved { moved = true }
    }

    var showsCard: Bool { stage != .idle }

    // Only the two buses and the stop are shown while the pair is followed (and not once the other has left).
    var focusing: Bool {
        guard stage == .watch, let live, let browse, let current = now?.state, current != .left else { return false }
        if browse.stop != nil || browse.departurePick != nil || browse.filter != nil { return false }
        if let id = live.selection, let vehicle = live.fleet?.vehicles[id], let pair {
            return vehicle.trip == pair.mine.trip || vehicle.trip == pair.theirs.trip
        }
        return true
    }

    private func vehicles(_ fleet: Fleet?) -> (mine: Vehicle?, theirs: Vehicle?) {
        guard let pair, let all = fleet?.vehicles else { return (nil, nil) }
        return (Connection.followed(trip: pair.mine.trip, hint: mineId, in: all),
                Connection.followed(trip: pair.theirs.trip, hint: theirsId, in: all))
    }

    private func focusPoints() -> [CLLocationCoordinate2D] {
        guard let pair else { return [] }
        let found = vehicles(live?.fleet)
        var points = [found.mine, found.theirs].compactMap { $0?.coordinate }
        points.append(CLLocationCoordinate2D(latitude: pair.at.latitude, longitude: pair.at.longitude))
        return points
    }

    private func fit(force: Bool) {
        let points = focusPoints()
        guard points.count > 1 || (points.count == 1 && force) else { return }
        let t = Date().timeIntervalSince1970
        if !force, t - lastFit < 4 { return }
        lastFit = t
        command = MapCommand(.route, points)
    }

    // The scene with only what the pair needs: the two buses with their minutes, the way each still has to go and a ring at
    // the stop. Everything else (the other vehicles, the stations' boxes) is left off.
    func focused(_ scene: MapScene, fleet: Fleet?, now clock: Double) -> MapScene {
        guard focusing, let pair, let fleet else { return scene }
        var out = scene
        let found = vehicles(fleet)
        let there = now?.state == .there
        var shown: [Vehicle] = []
        var signs: [String: MinutesSign] = [:]
        var lines: [RouteLine] = []
        func place(_ id: String, _ latitude: Double, _ longitude: Double) -> ChosenPlace {
            ChosenPlace(index: 0, latitude: latitude, longitude: longitude, ids: [id], distance: 0, own: nil)
        }
        let ms = clock * 1000
        let items: [(vehicle: Vehicle?, trip: String, stop: String, latitude: Double, longitude: Double, show: Bool)] = [
            (found.mine, pair.mine.trip, pair.at.stopId, pair.at.latitude, pair.at.longitude, !there),
            (found.theirs, pair.theirs.trip, pair.to.stopId, pair.to.latitude, pair.to.longitude, true)
        ]
        for item in items where item.show {
            guard let vehicle = item.vehicle else { continue }
            shown.append(vehicle)
            if let sign = Arrivals.arrivalFor(item.trip, places: [place(item.stop, item.latitude, item.longitude)], message: message,
                                              nowMs: ms, maxMinutes: 20) {
                signs[vehicle.id] = sign
            }
            let path = Self.pathTo(stop: item.stop, rows: live?.connectionStops[item.trip] ?? [])
            let ahead = Connection.lineAhead(path, at: vehicle.coordinate)
            if ahead.count > 1 {
                let key = "connection-\(item.trip)-\(ahead.count)-\(Int(vehicle.latitude * 10_000))-\(Int(vehicle.longitude * 10_000))"
                lines.append(RouteLine(key: key, colorKey: fleet.route(vehicle.line).colorKey, points: ahead))
            }
        }
        out.vehicles = shown
        out.counts = []
        out.outlines = []
        out.lines = lines
        out.hiddenLine = nil
        out.signs = signs
        out.minutesOn = true
        out.foundStop = StopPlace(id: pair.at.stopId, name: pair.at.stopName, dir: "", latitude: pair.at.latitude,
                                   longitude: pair.at.longitude, ids: [pair.at.stopId], gates: [:], routes: [], words: [])
        return out
    }

    // A trip's stops in order as a line, up to the stop where the two meet (the whole trip when that stop is not in it).
    static func pathTo(stop: String, rows: [Arrival]) -> [CLLocationCoordinate2D] {
        let ordered = rows.sorted { $0.id < $1.id }
        var upTo = ordered
        if let at = ordered.firstIndex(where: { $0.stopId == stop }) { upTo = Array(ordered[...at]) }
        return upTo.compactMap { row -> CLLocationCoordinate2D? in
            guard let latitude = row.latitude, let longitude = row.longitude else { return nil }
            return CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
        }
    }
}
