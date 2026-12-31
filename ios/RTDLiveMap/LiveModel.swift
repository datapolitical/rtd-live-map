import Foundation
import Combine
import CoreLocation
import OSLog
import UIKit

private actor FleetCache {
    private let location = URL.cachesDirectory.appending(path: "fleet-v2.json")
    private var lastWrite: Date?

    func read() -> Fleet? {
        guard let data = try? Data(contentsOf: location), data.count <= Relay.limit,
              let fleet = try? JSONDecoder().decode(Fleet.self, from: data),
              fleet.usable(at: Date().timeIntervalSince1970) else { return nil }
        return fleet
    }

    func save(_ fleet: Fleet) {
        guard lastWrite.map({ Date().timeIntervalSince($0) >= 25 }) ?? true else { return }
        do {
            try JSONEncoder().encode(fleet).write(to: location, options: .atomic)
            lastWrite = Date()
        } catch {
            // A cache miss only affects the next launch.
        }
    }
}

@MainActor
final class LiveModel: ObservableObject {
    enum Link { case starting, connected, waiting, retrying, incompatible, example }
    enum Stops: Equatable { case none, loading, unavailable, ready([Arrival]) }

    @Published private(set) var fleet: Fleet?
    @Published private(set) var link = Link.starting
    @Published private(set) var confirmed = false
    @Published private(set) var state = Selection()
    @Published private(set) var stops = Stops.none
    // The stops of the trips asked for to draw a picked route's line (one per direction): an empty list says
    // the trip could not be had. Owned by whoever asked (BrowseModel).
    @Published private(set) var lineStops: [String: [Arrival]] = [:]
    // The stops of the trips "Will I make my connection?" follows (Connection/), by trip. Owned by ConnectionModel.
    @Published private(set) var connectionStops: [String: [Arrival]] = [:]
    private(set) var connectionFailed = Set<String>()     // trips whose stops the relay could not give (an error, not an empty answer)
    var selection: String? { state.vehicle }
    var selected: Vehicle? { selection.flatMap { fleet?.vehicles[$0] } }
    // A vehicle a Live Activity follows: its trip keeps being requested while nothing else is selected.
    var pinnedVehicle: String? {
        didSet { if pinnedVehicle != oldValue { requestStopsIfNeeded() } }
    }
    private var requested: Vehicle? { selected ?? pinnedVehicle.flatMap { fleet?.vehicles[$0] } }

    private let cache = FleetCache()
    private let session = URLSession(configuration: .ephemeral)
    private let log = Logger(subsystem: "com.chrisfnicholson.RTDLiveMap", category: "Startup")
    private var socket: URLSessionWebSocketTask?
    private var reader: Task<Void, Never>?
    private var snapshot: Task<Void, Never>?
    private var watchdog: Task<Void, Never>?
    private var retry: Task<Void, Never>?
    private var tripRefresh: Task<Void, Never>?
    private var repairTimer: Task<Void, Never>?
    private var relay = RelaySession()
    private var lineWanted: Set<String> = []
    private var connectionWanted: Set<String> = []
    private var generation = 0
    private var failures = 0
    private var lastFrame = Date()
    private var lastTrip: String?
    private var started = ProcessInfo.processInfo.systemUptime
    private var loggedCurrent = false
    private var isActive = false
    private var hiddenTimer: Task<Void, Never>?
    private var backgroundTask = UIBackgroundTaskIdentifier.invalid
    private var now: TimeInterval { Date().timeIntervalSince1970 }

    func activate() {
        guard link != .example,
              ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil else { return }
        hiddenTimer?.cancel()
        hiddenTimer = nil
        endBackgroundTask()
        if isActive {
            // Back within the minute the connection was kept: use it if it is still delivering,
            // otherwise start a new one at once. The fleet on screen stays; each vehicle shows its own age.
            if Hidden.shouldReconnect(socketOpen: socket != nil, silence: Date().timeIntervalSince(lastFrame)) {
                invalidate()
                failures = 0
                link = .starting
                connect()
            }
            return
        }
        isActive = true
        failures = 0
        started = ProcessInfo.processInfo.systemUptime
        loggedCurrent = false
        if fleet?.usable(at: now) == false { fleet = nil }
        link = .starting
        connect()
        let mine = generation
        if fleet == nil {
            Task { [weak self, cache] in
                guard let saved = await cache.read(), let self, mine == self.generation,
                      self.fleet == nil, saved.usable(at: self.now) else { return }
                self.fleet = saved
                self.record("last-known")
            }
        }
    }

    func deactivate() {
        guard link != .example else { return }
        hiddenTimer?.cancel()
        hiddenTimer = nil
        endBackgroundTask()
        isActive = false
        invalidate()
        link = .starting
    }

    // The phone went to the background. Like the web, keep the connection for up to a minute (iOS may
    // suspend the app sooner), then let it go. Coming back within that time needs no reconnect.
    func enterBackground() {
        guard link != .example, isActive else { return }
        hiddenTimer?.cancel()
        endBackgroundTask()
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Finish live updates") { [weak self] in
            Task { @MainActor in self?.closeHidden() }
        }
        hiddenTimer = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(Hidden.keepSeconds)) } catch { return }
            self?.closeHidden()
        }
    }

    private func closeHidden() {
        guard isActive else { return }
        deactivate()
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    func refresh() {
        guard link != .example else { return }
        deactivate()
        activate()
    }

    private func invalidate() {
        generation += 1
        reader?.cancel()
        snapshot?.cancel()
        watchdog?.cancel()
        retry?.cancel()
        tripRefresh?.cancel()
        repairTimer?.cancel()
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        relay = RelaySession()
        lastTrip = nil
        confirmed = false
        stops = .none
    }

    private func connect() {
        guard isActive else { return }
        let mine = generation
        let url = URL(string: "wss://live.chrisfnicholson.com/live/stream?all=1&gz=1")!
        let ws = session.webSocketTask(with: url)
        ws.maximumMessageSize = Relay.limit
        socket = ws
        lastFrame = Date()
        ws.resume()
        let httpURL = URL(string: "https://live.chrisfnicholson.com/live/snapshot?all=1&gz=1")!
        let request = URLRequest(url: httpURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        snapshot = Task { [weak self, session] in
            do {
                let (data, response) = try await session.data(for: request)
                guard (response as? HTTPURLResponse)?.statusCode == 200,
                      case let .snapshot(value) = try await Relay.decode(data, after: nil),
                      let self, mine == self.generation, !Task.isCancelled else { return }
                self.offer(value, fromSocket: false)
            } catch {
                // The independent WebSocket can still provide its first snapshot.
            }
        }
        reader = Task { [weak self] in
            var base: Fleet?
            do {
                while !Task.isCancelled {
                    let data: Data
                    switch try await ws.receive() {
                    case .data(let bytes): data = bytes
                    case .string(let text): data = Data(text.utf8)
                    @unknown default: throw FeedError.invalid
                    }
                    var result: Result<Frame, FeedError> = .success(.ignore)
                    do { result = .success(try await Relay.decode(data, after: base)) } catch let error as FeedError { result = .failure(error) }
                    guard let self, mine == self.generation, !Task.isCancelled else { return }
                    let outcome = try self.relay.receive(result, now: self.now)
                    if let fleet = outcome.draw { base = fleet }
                    if self.relay.seq == nil { base = nil }
                    if let trip = outcome.trip { self.received(trip: trip.id, arrivals: trip.stops) }
                    if let fleet = outcome.draw { self.offer(fleet, fromSocket: true) }
                    self.perform(outcome.actions, on: ws, generation: mine)
                }
            } catch {
                guard let self, mine == self.generation else { return }
                if (error as? FeedError) == .wrongVersion {
                    self.invalidate()
                    self.link = .incompatible
                } else {
                    self.reconnect()
                }
            }
        }
        watchdog = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                guard let self, self.generation == mine else { return }
                if Date().timeIntervalSince(self.lastFrame) > 30 {
                    self.reconnect()
                    return
                }
                if self.fleet?.usable(at: self.now) == false {
                    self.fleet = nil
                    self.confirmed = false
                    self.link = .waiting
                    self.requestStopsIfNeeded()
                }
            }
        }
    }

    // What the session decided: confirm, ask for a repair on this connection, replace it, or note the relay is alive.
    private func perform(_ actions: [RelaySession.Action], on ws: URLSessionWebSocketTask, generation mine: Int) {
        for action in actions {
            switch action {
            case .alive:
                lastFrame = Date()
                failures = 0
            case .ack(let seq):
                send(#"{"type":"ack","v":2,"seq":\#(seq)}"#, on: ws, generation: mine)
            case .sync(let seq):
                let wire = seq.map { String($0) } ?? "null"
                send(#"{"type":"sync","v":2,"seq":\#(wire)}"#, on: ws, generation: mine)
                let count = relay.syncCount
                repairTimer?.cancel()
                repairTimer = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(RelaySession.syncWaitSeconds)) } catch { return }
                    guard let self, self.generation == mine else { return }
                    self.perform(self.relay.repairTimedOut(count), on: ws, generation: mine)
                }
            case .reconnect:
                reconnect()
                return
            }
        }
    }

    // A write on a connection that is closing is not an error here; its close is handled where it is seen.
    private func send(_ text: String, on ws: URLSessionWebSocketTask, generation mine: Int) {
        Task { [weak self] in
            do { try await ws.send(.string(text)) } catch {
                guard let self, self.generation == mine, self.socket === ws else { return }
                self.reconnect()
            }
        }
    }

    // A trip reply: the open card's trip, or one asked for a route's line.
    private func received(trip: String, arrivals: [Arrival]?) {
        if lineWanted.remove(trip) != nil { lineStops[trip] = arrivals ?? [] }
        if connectionWanted.remove(trip) != nil {
            if let arrivals { connectionStops[trip] = arrivals; connectionFailed.remove(trip) } else {
                connectionFailed.insert(trip)
                if connectionStops[trip] == nil { connectionStops[trip] = [] }
            }
        }
        if trip == lastTrip, trip == requested?.tripToRequest {
            stops = arrivals.map(Stops.ready) ?? .unavailable
            state.dropStop(ifMissingFrom: (arrivals ?? []).upcoming(at: now).map(\.id))
        }
    }

    // The stops of a trip for a route's line: asked once, answered into `lineStops`, asked again after a reconnect.
    func requestLine(trip: String) {
        guard lineStops[trip] == nil else { return }
        #if DEBUG
        if link == .example {
            lineStops[trip] = SampleFleet.stops(now: now)
            return
        }
        #endif
        lineWanted.insert(trip)
        sendLine(trip)
    }

    // The stops of a trip for the connection card: asked once, answered into `connectionStops`; `refresh` asks again and
    // keeps the old answer until the new one comes.
    func requestConnectionTrip(_ trip: String, refresh: Bool = false) {
        guard !trip.isEmpty, refresh || connectionStops[trip] == nil else { return }
        #if DEBUG
        if link == .example {
            connectionStops[trip] = SampleConnection.stops(trip: trip, now: now)
            return
        }
        #endif
        connectionWanted.insert(trip)
        sendLine(trip)
    }

    func forgetConnectionTrips(except keep: Set<String> = []) {
        connectionWanted = connectionWanted.intersection(keep)
        connectionStops = connectionStops.filter { keep.contains($0.key) }
        connectionFailed = connectionFailed.intersection(keep)
    }

    func forgetLines(except keep: Set<String> = []) {
        lineWanted = lineWanted.intersection(keep)
        lineStops = lineStops.filter { keep.contains($0.key) }
    }

    private func sendLine(_ trip: String) {
        guard let socket, link == .connected,
              let data = try? JSONEncoder().encode(["type": "trip", "tripId": trip]) else { return }
        let text = String(decoding: data, as: UTF8.self)
        send(text, on: socket, generation: generation)
    }

    private func resendLines() {
        for trip in lineWanted { sendLine(trip) }
        for trip in connectionWanted { sendLine(trip) }
    }

    private func reconnect() {
        invalidate()
        link = .retrying
        let mine = generation
        let delay = min(15.0, 0.5 * pow(2.0, Double(min(failures, 5)))) * Double.random(in: 0.8...1.2)
        failures += 1
        retry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard let self, self.generation == mine else { return }
            self.connect()
        }
    }

    private func offer(_ value: Fleet, fromSocket: Bool) {
        guard value.current(at: now) else {
            if !confirmed { link = .waiting }
            return
        }
        guard value.canReplace(fleet) else { return }
        fleet = value
        confirmed = true
        if fromSocket {
            link = .connected
            snapshot?.cancel()
        } else if link != .connected {
            link = .starting
        }
        if !loggedCurrent {
            record(fromSocket ? "socket fleet" : "HTTP fleet")
            loggedCurrent = true
        }
        Task { [cache] in await cache.save(value) }
        requestStopsIfNeeded()
        if fromSocket { resendLines() }
    }

    private func record(_ event: String) {
        let elapsed = Int((ProcessInfo.processInfo.systemUptime - started) * 1000)
        let age = fleet?.age(at: now) ?? -1
        log.info("\(event, privacy: .public) ready after \(elapsed) ms, source age \(age) s")
    }

    func select(_ id: String?) {
        state.select(id)
        requestStopsIfNeeded()
    }

    // The rider panned or zoomed the map: stop following the vehicle.
    func riderMoved() {
        if state.following { state.riderMoved() }
    }

    // The card's centre button: follow the vehicle again.
    func recenter() { state.recenter() }

    // A stop picked in the card's list or on the map. Returns where the map should go, if anywhere.
    func pickStop(_ sequence: Int, fromMap: Bool) -> CLLocationCoordinate2D? {
        guard state.pick(stop: sequence, fromMap: fromMap), case .ready(let rows) = stops,
              let row = rows.first(where: { $0.id == sequence }),
              let latitude = row.latitude, let longitude = row.longitude else { return nil }
        return CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }

    func backToBus() { state.backToBus() }

    private func requestStopsIfNeeded() {
        let wanted = requested?.tripToRequest
        if link == .example {
            #if DEBUG
            stops = wanted == nil ? .none : .ready(SampleFleet.stops(now: now))
            #endif
            return
        }
        guard wanted != lastTrip else { return }
        tripRefresh?.cancel()
        lastTrip = nil
        stops = .none
        guard let wanted, let socket, link == .connected,
              let data = try? JSONEncoder().encode(["type": "trip", "tripId": wanted]) else { return }
        lastTrip = wanted
        stops = .loading
        let mine = generation
        let message = String(decoding: data, as: UTF8.self)
        tripRefresh = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await socket.send(.string(message))
                    try await Task.sleep(for: .seconds(10))
                    guard let self, mine == self.generation, self.lastTrip == wanted else { return }
                    if self.stops == .loading { self.stops = .unavailable }
                    try await Task.sleep(for: .seconds(10))
                } catch {
                    if !Task.isCancelled, let self, mine == self.generation, self.lastTrip == wanted {
                        self.reconnect()
                    }
                    return
                }
            }
        }
    }

    #if DEBUG
    static func example(select id: String? = nil, stop: Int? = nil) -> LiveModel {
        let model = LiveModel()
        model.fleet = SampleFleet.fleet(now: Date().timeIntervalSince1970)
        model.link = .example
        model.confirmed = true
        if let id { model.select(id) }
        if let stop { _ = model.pickStop(stop, fromMap: false) }
        return model
    }
    #endif
}
