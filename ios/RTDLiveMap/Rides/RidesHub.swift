import Foundation
import SwiftUI
import Combine
import CoreLocation

enum RidesPage: Hashable {
    case calendar, stats, settings, diagnostics, trips, importFile
    case day(String)
    case edit(UUID)
}

struct RideSuggestion: Equatable {
    var vehicleId: String
    var label: String
    var since: Date
}

enum TripBanner: Equatable {
    case open(Candidate)
    case offer(Candidate, Candidate)
}

// How the map may be moved to show a trip's stop and its vehicle once the vehicle is known.
enum TripFrame { case no, ifUntouched, always }

private struct RidesKey: EnvironmentKey {
    static let defaultValue: RidesHub? = nil
}

extension EnvironmentValues {
    // nil when the rides layer is not there (previews, tests): the card then shows nothing extra.
    var rides: RidesHub? {
        get { self[RidesKey.self] }
        set { self[RidesKey.self] = newValue }
    }
}

// Everything the rides layer does, in one place the map screen owns. It is optional end to end: with every
// setting off and every permission refused, it only listens to the map and draws a small button.
@MainActor
final class RidesHub: ObservableObject {
    static let settingsKey = "rides.settings.v1"

    @Published var settings: AlertSettings { didSet { if settings != oldValue { settingsChanged(from: oldValue) } } }
    @Published var showRides = false
    @Published var path: [RidesPage] = []
    @Published private(set) var trips: [LearnedTrip] = []
    @Published private(set) var banner: TripBanner? {
        didSet { if case .open(_)? = banner { return }; stopToday() }
    }
    @Published private(set) var today: TripNow?          // today's departure for the open banner, from the stop feed
    @Published private(set) var todayChecked = false     // the stop feed has answered (or failed) at least once
    @Published private(set) var suggestion: RideSuggestion?
    @Published private(set) var notice: String?
    @Published var askKeep = false
    @Published var importState = ImportState.idle       // the MyRide file the rider is looking at (RidesImportScreens)
    var stopList: () async -> StopsFile? = { nil }      // the app's stop list, for naming the stops in a MyRide file

    let store: RideStore
    let activities = RideActivities()
    // Whether a "Will I make my connection?" pair is being followed (set where both exist: RTDLiveMapApp). While it is, no
    // card is started or scheduled by the app for a usual trip (AutomaticCards).
    var connectionFollowed: () -> Bool = { false }
    let location = RiderLocation()
    let diagnostics = Diagnostics()
    lazy var background = BackgroundFollow(activities: activities, location: location, diagnostics: diagnostics)

    private(set) weak var model: LiveModel?
    private var sendCommand: ((MapCommand) -> Void)?
    private var pickVehicle: ((String) -> Void)?     // the map screen's own way to select a vehicle (it clears a route filter that hides it)
    private var bag = Set<AnyCancellable>()
    private var active = false
    private var riderStarted = false
    private var selectingByApp = false
    private var loading = false
    private var predicted = false
    private var opened = false
    private var pendingRecord: (vehicle: Vehicle, route: Route, origin: RideOrigin)?
    private var pendingLink: RideLink.Target?
    private var pendingStop: Int?
    private var samples = [RideSample]()
    private var quieted = [String: Date]()
    private var held: (rows: [Arrival], at: Date, vehicle: String?)?
    private var watching: Task<Void, Never>?
    private var noticeTask: Task<Void, Never>?
    private var boardedToday = Set<String>()
    private var suggestedAt = Date.distantPast
    private var todayTask: Task<Void, Never>?
    private var todayCandidate: String?
    private var lastObservation: StopObservation?
    private var todayFrame = TripFrame.no
    private var framedOnVehicle = false
    private let observe: (String, [String]) async -> StopObservation?
    private let fedByHand: Bool                           // the sample hub answers the stop feed itself

    init(store: RideStore? = nil, settings fixed: AlertSettings? = nil,
         observer: ((String, [String]) async -> StopObservation?)? = nil) {
        let store = store ?? RideStore()
        self.store = store
        self.fedByHand = observer != nil
        self.observe = observer ?? { key, ids in await CardFeedClient.observe(stopKey: key, stopIds: ids) }
        if let fixed {
            settings = fixed
        } else if let data = UserDefaults.standard.data(forKey: Self.settingsKey),
                  let saved = try? JSONDecoder().decode(AlertSettings.self, from: data) {
            settings = saved
        } else {
            settings = AlertSettings()
        }
        store.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }.store(in: &bag)
        activities.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }.store(in: &bag)
        location.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }.store(in: &bag)
        diagnostics.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }.store(in: &bag)
        store.$book.dropFirst().sink { [weak self] _ in
            DispatchQueue.main.async { self?.relearn() }
        }.store(in: &bag)
        activities.$followed.dropFirst().sink { [weak self] value in
            if value == nil || value?.vehicleId.isEmpty == true { self?.model?.pinnedVehicle = nil }
            self?.syncBackground()
        }.store(in: &bag)
        location.$status.dropFirst().sink { [weak self] _ in self?.syncBackground() }.store(in: &bag)
        location.onFix = { [weak self] fix in
            self?.fixArrived(fix)
            // A fix may be the first one that tells which stop is near the rider.
            if self?.activities.followed != nil { self?.refreshActivity(self?.model?.fleet) }
        }
    }

    // MARK: Connecting to the map

    func attach(model: LiveModel, command: @escaping (MapCommand) -> Void, pick: @escaping (String) -> Void) {
        guard self.model == nil else { return }
        self.model = model
        sendCommand = command
        pickVehicle = pick
        model.$stops.sink { [weak self] value in self?.stopsChanged(value) }.store(in: &bag)
        model.$fleet.sink { [weak self] value in self?.diagnostics.noteFleet(value) }.store(in: &bag)
        model.$fleet.throttle(for: .seconds(3), scheduler: DispatchQueue.main, latest: true)
            .sink { [weak self] value in self?.fleetChanged(value) }.store(in: &bag)
        model.$state.sink { [weak self] value in
            // A stop picked on the followed vehicle's card after following started replaces the stop it counts down to.
            if let self, let followed = self.activities.followed, followed.vehicleId == value.vehicle,
               let stop = value.stop, stop != followed.stopSequence {
                self.activities.retarget(stop: stop)
                self.refreshActivity(self.model?.fleet)
            }
            self?.selectionChanged(value.vehicle)
        }.store(in: &bag)
        // Rides are read only after the first vehicles are on the screen (or after a few seconds without any).
        model.$fleet.compactMap { $0 }.first().sink { [weak self] _ in self?.scheduleLoad() }.store(in: &bag)
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            self?.scheduleLoad()
        }
        if let followed = activities.followed, !followed.vehicleId.isEmpty { model.pinnedVehicle = followed.vehicleId }
        // A store that is already loaded (the sample rides) has nothing to wait for.
        if store.isReady {
            relearn()
            predicted = false
            predictIfNeeded()
        }
    }

    func setActive(_ on: Bool) {
        guard on != active else { return }
        active = on
        if on {
            diagnostics.noteActive()
            // A card the app ended on the way out is replaced by a new one, with what the app knows now.
            activities.resumeIfHandedOff()
            refreshActivity(model?.fleet)
            predicted = false
            if store.isReady {
                predictIfNeeded()
                scheduleAutomatic()
            } else {
                Task { await store.load(); afterLoad() }
            }
            startWatching()
        } else {
            diagnostics.noteBackground()
            stopToday()
            watching?.cancel()
            watching = nil
            samples = []
        }
        syncFollowing()
        syncBackground()
    }

    // The app is in the background (not just covered by a sheet or the app switcher). With a card up and nothing keeping the
    // app running, the card is ended now for iOS to remove after the stop's time: see RideActivities.handOff.
    func appWentToBackground() {
        guard FollowPolicy.handsCardOnBackground(hasCard: activities.followed != nil, backgroundRunning: background.isRunning) else { return }
        activities.handOff()
        diagnostics.noteFollow("card ended for iOS to remove: the app is not kept running")
    }

    // Background location and the light feed for a followed vehicle: see BackgroundFollow.
    private func syncBackground() {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.background.sync(foreground: self.active)
            self.objectWillChange.send()
        }
    }

    // The words under the follow buttons: what updates while the phone is locked, or why not.
    func followNote(for vehicle: Vehicle) -> String? {
        guard let followed = activities.followed, followed.vehicleId == vehicle.id else { return nil }
        var lines: [String] = []
        if followed.onBus, followed.stopSequence == nil {
            lines.append("Pick the stop where you get off on this card and the Lock Screen counts down to it.")
        }
        if location.refused {
            lines.append("Location is off for this app, so updates stop when the phone is locked. Allow it in Settings to keep them coming.")
        } else if background.isRunning {
            lines.append("Keeps updating while the phone is locked, until the vehicle reaches your stop (2 hours at most). Your location stays on this iPhone.")
        }
        return lines.isEmpty ? nil : lines.joined(separator: "\n")
    }

    // The rider has started using the map: a panned or zoomed map, a search, a located position.
    var onTouched: (() -> Void)?     // calendar trips: the rider touched the map
    func touched() {
        riderStarted = true
        onTouched?()
    }

    private func scheduleLoad() {
        guard !loading, !store.isReady else { return }
        loading = true
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard let self else { return }
            await self.store.load()
            self.loading = false
            self.afterLoad()
        }
    }

    // The phone was unlocked: a file that could not be read while it was locked can be read now.
    func protectedDataAvailable() {
        guard !store.isReady else { return }
        Task { await store.load(); afterLoad() }
    }

    private func afterLoad() {
        guard store.isReady else { return }
        relearn()
        predictIfNeeded()
        scheduleAutomatic()
        startWatching()
    }

    // MARK: Following what the map knows

    private func selectionChanged(_ id: String?) {
        if id != nil, !selectingByApp { riderStarted = true }
        selectingByApp = false
        syncFollowing()
    }

    private func stopsChanged(_ value: LiveModel.Stops) {
        guard case .ready(let rows) = value else { return }
        held = (rows, Date(), model?.selection ?? model?.pinnedVehicle)
        if let target = pendingStop, let point = model?.pickStop(target, fromMap: false) {
            sendCommand?(MapCommand(.stop, [point]))
            pendingStop = nil
        }
        refreshActivity(model?.fleet)
    }

    private func fleetChanged(_ fleet: Fleet?) {
        refreshActivity(fleet)
        resolvePendingLink()
        rebuildToday()
    }

    private func rows(for vehicle: String) -> (rows: [Arrival], at: Date)? {
        guard let held, held.vehicle == vehicle else { return nil }
        return (held.rows, held.at)
    }

    private func refreshActivity(_ fleet: Fleet?) {
        guard let followed = activities.followed, !followed.vehicleId.isEmpty else { return }
        // While the phone is locked and the light feed is running, only it updates the activity.
        guard active || !background.isRunning else { return }
        let now = Date()
        let current = fleet.map { $0.current(at: now.timeIntervalSince1970) } ?? false
        let seen = rows(for: followed.vehicleId)
        activities.refresh(vehicle: fleet?.vehicles[followed.vehicleId], rows: seen?.rows, tripReceived: seen?.at,
                           fleetKnown: current, rider: location.point, now: now)
    }

    // MARK: Live Activities the rider starts

    func follow(_ vehicle: Vehicle, route: Route) {
        let stop = model?.state.stop
        let seen = rows(for: vehicle.id)
        let attributes = RideActivities.attributes(vehicle: vehicle, route: route, rows: seen?.rows, stopSequence: stop)
        let now = Date()
        let rider = location.point
        let state = RideActivityFeed.state(vehicle: vehicle, rows: seen?.rows, picked: stop, locked: nil, rider: rider, onBus: false,
                                           tripReceived: seen?.at.timeIntervalSince1970, now: now.timeIntervalSince1970)
        // The stop near the rider is chosen once and kept for the trip.
        var locked: Int?
        if let rows = seen?.rows,
           let choice = RiderStop.choose(rows: rows, picked: stop, locked: nil, rider: rider, onBus: false, now: now.timeIntervalSince1970),
           choice.role == .nearYou { locked = choice.row.id }
        if activities.start(attributes, state: state, locked: locked) == nil {
            model?.pinnedVehicle = vehicle.id
            say("Following on your Lock Screen")
            // Following is what needs location (a stop near you, updates while locked): ask when it is first used.
            location.askWhenInUse()
            location.requestOnce()
            syncBackground()
        } else {
            say(activities.message)
        }
    }

    func stopFollowing() {
        activities.stop()
        model?.pinnedVehicle = nil
    }

    // MARK: Recording a ride

    func markOnBus(_ vehicle: Vehicle, route: Route, origin: RideOrigin = .tapped) {
        // On the bus: the stop near the rider is no longer guessed; the Lock Screen uses the next stop until they pick theirs.
        activities.setOnBus(vehicle.id)
        refreshActivity(model?.fleet)
        guard settings.keepRides else {
            pendingRecord = (vehicle, route, origin)
            askKeep = true
            return
        }
        save(vehicle, route, origin)
    }

    func answerKeep(_ yes: Bool) {
        askKeep = false
        defer { pendingRecord = nil }
        guard yes else { return }
        settings.keepRides = true
        if let pending = pendingRecord { save(pending.vehicle, pending.route, pending.origin) }
    }

    private func save(_ vehicle: Vehicle, _ route: Route, _ origin: RideOrigin) {
        let now = Date()
        var ride = RideRecording.make(vehicle: vehicle, route: route, rows: rows(for: vehicle.id)?.rows, now: now)
        ride.origin = origin
        switch store.add(ride) {
        case .added:
            for trip in trips where trip.route == ride.route && abs(trip.minuteOfDay - Denver.minuteOfDay(ride.boardedAt)) <= 45 {
                boardedToday.insert(trip.id)
            }
            AlertNotifier.clearDelivered()
            say("Saved to this iPhone")
        case .duplicate:
            say("Already saved a moment ago")
        case .notReady:
            say("Rides are still loading. Try again in a moment.")
        }
    }

    func ridesOn(_ vehicle: String) -> [Ride] { store.book.ridesOnVehicle(vehicle) }

    // MARK: Suggestions (the phone moving along with one vehicle)

    private func syncFollowing() {
        let want = active && settings.suggestRides && location.allowed
        location.follow(want)
        if !want { samples = []; suggestion = nil }
    }

    private func fixArrived(_ fix: CLLocation) {
        guard settings.suggestRides, active, fix.horizontalAccuracy >= 0, let fleet = model?.fleet else { return }
        let now = Date().timeIntervalSince1970
        guard fleet.current(at: now) else { return }
        let here = GeoPoint(latitude: fix.coordinate.latitude, longitude: fix.coordinate.longitude)
        var near = [String: RideSample.Nearby]()
        for vehicle in fleet.inService where abs(vehicle.latitude - here.latitude) < 0.004 && abs(vehicle.longitude - here.longitude) < 0.006 {
            let point = GeoPoint(latitude: vehicle.latitude, longitude: vehicle.longitude)
            guard here.meters(to: point) <= 300 else { continue }
            near[vehicle.id] = RideSample.Nearby(point: point, reported: vehicle.age(at: now).map { now - TimeInterval($0) })
        }
        samples.append(RideSample(time: now, rider: here, accuracy: fix.horizontalAccuracy, nearby: near))
        samples.removeAll { now - $0.time > 200 }
        switch RideMatcher.evaluate(samples, now: now) {
        case .suggest(let id, let since):
            guard suggestion?.vehicleId != id, (quieted[id] ?? .distantPast) < Date(),
                  !store.book.ridesOnVehicle(id).contains(where: { abs($0.boardedAt.timeIntervalSinceNow) < RideBook.duplicateWindow }),
                  let vehicle = fleet.vehicles[id] else { return }
            let route = fleet.route(vehicle.line)
            suggestion = RideSuggestion(vehicleId: id, label: (route.isRail ? "Train " : "Route ") + route.label + " (vehicle \(Vehicle.plainNumber(id)))",
                                        since: Date(timeIntervalSince1970: since))
            suggestedAt = Date()
        case .ambiguous, .none:
            if suggestion != nil, Date().timeIntervalSince(suggestedAt) > 90 { suggestion = nil }
        }
    }

    func confirmSuggestion() {
        guard let suggestion, let fleet = model?.fleet, let vehicle = fleet.vehicles[suggestion.vehicleId] else {
            self.suggestion = nil
            return
        }
        quieted[suggestion.vehicleId] = Date().addingTimeInterval(30 * 60)
        self.suggestion = nil
        markOnBus(vehicle, route: fleet.route(vehicle.line), origin: .suggestionConfirmed)
    }

    func dismissSuggestion() {
        if let suggestion { quieted[suggestion.vehicleId] = Date().addingTimeInterval(30 * 60) }
        suggestion = nil
    }

    // MARK: Learned trips and the prediction on opening

    private func relearn() {
        let next = settings.learnTrips && store.isReady ? TripLearning.learn(from: store.book.rides, now: Date()) : []
        if next != trips { trips = next }
        updatePlanFile()
    }

    private var context: PredictionContext {
        PredictionContext(now: Date(), rider: location.point, riderAccuracy: location.accuracy,
                          blocked: store.blocked, dismissed: store.dismissed, riderStarted: riderStarted)
    }

    func candidatesToday() -> [Candidate] {
        let now = Date()
        let service = ServiceCalendar().serviceDay(on: now)
        return trips.filter { $0.serviceDay == service }
            .map { Candidate(trip: $0, expected: Denver.date(on: now, minuteOfDay: $0.minuteOfDay), rank: $0.score, distance: nil) }
            .sorted { $0.expected < $1.expected }
    }

    private func predictIfNeeded() {
        guard settings.learnTrips, store.isReady, !predicted else { return }
        predicted = true
        switch TripPrediction.predict(trips, context) {
        case .open(let best):
            banner = .open(best)
            let moves = !riderStarted && !opened
            if moves {
                opened = true
                moveTo(best.trip)
            }
            startToday(for: best, frame: moves ? .ifUntouched : .no)
        case .offerTwo(let first, let second):
            banner = .offer(first, second)
        case .none:
            banner = nil
        }
    }

    private func moveTo(_ trip: LearnedTrip) {
        guard let point = trip.stopPoint else { return }
        sendCommand?(MapCommand(.street, [CLLocationCoordinate2D(latitude: point.latitude, longitude: point.longitude)]))
    }

    // The rider picked a trip from the list or from "choose another trip": always allowed to move the map.
    func openTrip(_ candidate: Candidate) {
        banner = .open(candidate)
        showRides = false
        moveTo(candidate.trip)
        startToday(for: candidate, frame: .always)
    }

    // MARK: Today's departure for the banner

    // Asks the stop feed about the trip's boarding stop now and every half minute while the banner stays open, and
    // keeps today's matched departure, its vehicle and how old the data is. Only public stop ids are sent.
    private func startToday(for candidate: Candidate, frame: TripFrame) {
        stopToday()
        guard let stopId = candidate.trip.stopId, model?.link != .example || fedByHand else {
            todayChecked = true       // nothing to ask: the banner says there is no live time, not that it is checking
            return
        }
        todayCandidate = candidate.id
        todayFrame = frame
        let key = candidate.trip.stopKey
        todayTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                let answer = await self.observe(key, [stopId])
                guard !Task.isCancelled else { return }
                self.todayChecked = true
                if let answer {
                    self.lastObservation = answer
                    self.rebuildToday()
                }
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
                guard self.active else { return }
            }
        }
    }

    private func stopToday() {
        todayTask?.cancel()
        todayTask = nil
        todayCandidate = nil
        lastObservation = nil
        framedOnVehicle = false
        if today != nil { today = nil }
        if todayChecked { todayChecked = false }
    }

    // Also run whenever the map's vehicles change, so "reported 9 s ago" follows the vehicle's own reports.
    private func rebuildToday() {
        guard let observation = lastObservation, case .open(let candidate)? = banner, candidate.id == todayCandidate else { return }
        let now = Date()
        let value = TripNowBuilder.make(trip: candidate.trip, expected: candidate.expected, observation: observation,
                                        sightings: sightings(for: observation, trip: candidate.trip, now: now), now: now)
        if today != value { today = value }
        // Once: the stop and the vehicle both in view, unless the rider has already taken the map into their own hands.
        let allowed = todayFrame == .always || (todayFrame == .ifUntouched && !riderStarted)
        guard allowed, !framedOnVehicle, let stop = candidate.trip.stopPoint,
              let region = TripFraming.region(stop: stop, vehicle: value.vehicle?.point) else { return }
        framedOnVehicle = true
        sendCommand?(MapCommand(.region, [CLLocationCoordinate2D(latitude: region.center.latitude, longitude: region.center.longitude),
                                          CLLocationCoordinate2D(latitude: region.latitudeSpan, longitude: region.longitudeSpan)]))
    }

    private func sightings(for observation: StopObservation, trip: LearnedTrip, now: Date) -> [VehicleSighting] {
        guard let fleet = model?.fleet else { return [] }
        let wanted = Set(observation.departures.map(\.tripId).filter { !$0.isEmpty })
        let rail = fleet.routes[trip.route]?.isRail ?? false
        let seconds = now.timeIntervalSince1970
        return fleet.vehicles.values.filter { !$0.trip.isEmpty && wanted.contains($0.trip) }.map { vehicle in
            VehicleSighting(id: vehicle.id, tripId: vehicle.trip,
                            point: GeoPoint(latitude: vehicle.latitude, longitude: vehicle.longitude),
                            reportedAt: vehicle.age(at: seconds).map { now.addingTimeInterval(-TimeInterval($0)) }, isRail: rail)
        }
    }

    // The boarding stop of the trip the banner shows, drawn with the ring the map already has for a stop the rider found.
    func marked(_ scene: MapScene) -> MapScene {
        guard scene.foundStop == nil, case .open(let candidate)? = banner, let point = candidate.trip.stopPoint else { return scene }
        let trip = candidate.trip
        var next = scene
        next.foundStop = StopPlace(id: trip.stopId ?? trip.stopKey, name: trip.stopName, dir: trip.direction,
                                   latitude: point.latitude, longitude: point.longitude,
                                   ids: trip.stopId.map { [$0] } ?? [], gates: [:], routes: [trip.route], words: [])
        return next
    }

    func notToday(_ candidate: Candidate) {
        store.dismiss(DismissedTrip(key: candidate.trip.tripKey, minuteOfDay: candidate.trip.minuteOfDay, day: Denver.key(Date())),
                      today: Denver.key(Date()))
        predicted = false
        banner = nil
        predictIfNeeded()
        updatePlanFile()
    }

    func stopSuggesting(_ candidate: Candidate) {
        store.block(BlockedTrip(key: candidate.trip.tripKey, minuteOfDay: candidate.trip.minuteOfDay))
        predicted = false
        banner = nil
        predictIfNeeded()
        updatePlanFile()
    }

    func closeBanner() { banner = nil }

    // MARK: Alerts, and automatic Live Activities

    private func startWatching() {
        guard watching == nil, active, store.isReady, settings.notifications || settings.automaticActivities else { return }
        watching = Task { [weak self] in
            while !Task.isCancelled {
                await self?.checkTrips()
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
            }
        }
    }

    private func restartWatching() {
        watching?.cancel()
        watching = nil
        startWatching()
    }

    private func currentPlan() -> AlertPlan {
        var plan = AlertPlan(settings: settings, trips: trips, blocked: store.blocked, dismissed: store.dismissed)
        let today = Denver.key(Date())
        plan.sentDay = today
        if let stored = AlertPlanFile.load(), stored.sentDay == today {
            plan.sent = stored.sent
            plan.tracked = stored.tracked
            plan.boarded = stored.boarded
        }
        plan.boarded = Array(Set(plan.boarded).union(boardedToday))
        return plan
    }

    // The trips the checks will look at, and when, for the settings page: worked out from the same plan the checks run on.
    func watchedTrips(now: Date = Date()) -> [WatchedTrip] {
        TripCheck.watched(currentPlan(), now: now)
    }

    private var wantsPlan: Bool { settings.notifications || settings.automaticActivities || settings.backgroundChecks }

    private func updatePlanFile() {
        if wantsPlan, store.isReady, !trips.isEmpty {
            AlertPlanFile.save(currentPlan())
        } else {
            AlertPlanFile.erase()
        }
        BackgroundWatcher.shared.configure()
    }

    private func checkTrips() async {
        guard store.isReady, !trips.isEmpty, settings.notifications || settings.automaticActivities else { return }
        let now = Date()
        let result = await TripCheck.run(currentPlan(), now: now) { trip in
            await CardFeedClient.observe(stopKey: trip.stopKey, stopIds: [trip.stopId].compactMap { $0 })
        }
        AlertPlanFile.save(result.plan)
        for message in result.outcome.messages { await AlertNotifier.send(message) }
        guard settings.automaticActivities else { return }
        for match in result.outcome.matches where !match.departure.canceled {
            guard let predicted = match.departure.predicted, predicted > now else { continue }
            let state = RideActivityState(scheduled: match.departure.scheduled, predicted: predicted,
                                          reportedAt: match.observation.observedAt, basis: .live)
            if let followed = activities.followed {
                if followed.vehicleId.isEmpty, followed.place == match.trip.stopKey { activities.push(state) }
                continue
            }
            guard predicted.timeIntervalSince(now) <= 30 * 60, !activities.endedTripIds.contains(match.departure.tripId),
                  AutomaticCards.mayStart(connectionFollowed: connectionFollowed()) else { continue }
            activities.start(Self.attributes(for: match.trip, tripId: match.departure.tripId, scheduled: false), state: state)
            break
        }
    }

    static func attributes(for trip: LearnedTrip, tripId: String, scheduled: Bool) -> RideActivityAttributes {
        let paint = Paint(trip.colorKey)
        return RideActivityAttributes(kind: .departure, routeLabel: trip.routeLabel, fillHex: paint.fill.rideHex,
                                      inkHex: paint.ink.rideHex, isRail: false, destination: trip.destination,
                                      stopName: trip.stopName, vehicleId: "", tripId: tripId, stopSequence: nil,
                                      scheduledStart: scheduled, place: trip.stopKey)
    }

    // iOS 26 can start an activity at a set time. Asked for while the app is open, once per usual trip a day.
    private func scheduleAutomatic() {
        #if compiler(>=6.2)
        guard settings.automaticActivities, store.isReady, activities.enabled,
              AutomaticCards.maySchedule(connectionFollowed: connectionFollowed()) else { return }
        if #available(iOS 26.0, *) {
            let now = Date()
            let service = ServiceCalendar().serviceDay(on: now)
            let known = activities.knownTripIds
            let today = Denver.key(now)
            for trip in trips.prefix(8) where trip.serviceDay == service && trip.days >= TripCheck.minimumDays {
                let expected = Denver.date(on: now, minuteOfDay: trip.minuteOfDay)
                let start = expected.addingTimeInterval(-30 * 60)
                guard start > now.addingTimeInterval(120), !known.contains(trip.id),
                      !store.blocked.contains(where: { TripLearning.matches(trip, key: $0.key, minute: $0.minuteOfDay) }),
                      !store.dismissed.contains(where: { $0.day == today && TripLearning.matches(trip, key: $0.key, minute: $0.minuteOfDay) })
                else { continue }
                let state = RideActivityState(scheduled: expected, predicted: nil, reportedAt: nil, basis: .scheduleOnly)
                activities.schedule(Self.attributes(for: trip, tripId: trip.id, scheduled: true), state: state, at: start,
                                    title: "Route \(trip.routeLabel) at \(Denver.clock(expected))",
                                    body: "Your usual trip from \(trip.stopName) starts soon.")
            }
        }
        #endif
    }

    // MARK: Settings

    private func settingsChanged(from old: AlertSettings) {
        if let data = try? JSONEncoder().encode(settings) { UserDefaults.standard.set(data, forKey: Self.settingsKey) }
        if settings.learnTrips != old.learnTrips {
            relearn()
            if settings.learnTrips { predicted = false; predictIfNeeded() } else { banner = nil }
        }
        if settings.suggestRides != old.suggestRides {
            if settings.suggestRides { location.askWhenInUse() }
            syncFollowing()
        }
        if settings.notifications, !old.notifications { Task { _ = await AlertNotifier.ask() } }
        if settings.backgroundChecks, !old.backgroundChecks { location.askAlways() }
        if settings.automaticActivities, !old.automaticActivities { scheduleAutomatic() }
        restartWatching()
        updatePlanFile()
    }

    func eraseEverything() {
        Task {
            await store.eraseEverything()
            trips = []
            banner = nil
            suggestion = nil
            boardedToday = []
            AlertPlanFile.erase()
            AlertNotifier.clearDelivered()
            BackgroundWatcher.shared.configure()
            say("Everything the app kept about your rides was deleted from this iPhone")
        }
    }

    // MARK: Opening a link from a Live Activity

    func open(_ url: URL) {
        guard let target = RideLink.parse(url) else { return }
        pendingLink = target
        riderStarted = true
        resolvePendingLink()
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(20))
            guard let self, let left = self.pendingLink, left == target else { return }
            self.pendingLink = nil
            self.say(target.vehicle.isEmpty ? nil : "Vehicle \(Vehicle.plainNumber(target.vehicle)) is not on the map right now")
        }
    }

    private func resolvePendingLink() {
        guard let target = pendingLink, let model else { return }
        if target.vehicle.isEmpty {
            pendingLink = nil
            guard let place = target.place, let trip = trips.first(where: { $0.stopKey == place }) else { return }
            openTrip(Candidate(trip: trip, expected: Denver.date(on: Date(), minuteOfDay: trip.minuteOfDay), rank: trip.score, distance: nil))
            return
        }
        guard let vehicle = model.fleet?.vehicles[target.vehicle] else { return }
        pendingLink = nil
        selectingByApp = true
        pickVehicle?(vehicle.id)
        sendCommand?(MapCommand(.street, [vehicle.coordinate]))
        if let sequence = target.stopSequence { pendingStop = sequence }
    }

    // MARK: Small things

    func say(_ text: String?) {
        noticeTask?.cancel()
        notice = text
        guard text != nil else { return }
        noticeTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            self?.notice = nil
        }
    }

    func present(_ page: RidesPage?) {
        path = page.map { [$0] } ?? []
        showRides = true
    }
}

extension RidesHub {
    // The hub the map screen owns. With the debug sample arguments it holds made-up rides instead of the real file.
    static func standard() -> RidesHub {
        #if DEBUG
        if CommandLine.arguments.contains("-SampleRides") || RidesGallery.requested != nil { return sample() }
        #endif
        return RidesHub()
    }
}
