import Foundation
import Combine
import OSLog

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
    @Published private(set) var selection: String?
    @Published private(set) var stops = Stops.none
    @Published var filter: String?
    var selected: Vehicle? { selection.flatMap { fleet?.vehicles[$0] } }
    var visible: [Vehicle] {
        guard let fleet else { return [] }
        return fleet.inService.filter { filter == nil || $0.line == filter }
    }

    private let cache = FleetCache()
    private let session = URLSession(configuration: .ephemeral)
    private let log = Logger(subsystem: "com.chrisfnicholson.RTDLiveMap", category: "Startup")
    private var socket: URLSessionWebSocketTask?
    private var reader: Task<Void, Never>?
    private var snapshot: Task<Void, Never>?
    private var watchdog: Task<Void, Never>?
    private var retry: Task<Void, Never>?
    private var tripRefresh: Task<Void, Never>?
    private var generation = 0
    private var failures = 0
    private var lastFrame = Date()
    private var lastTrip: String?
    private var started = ProcessInfo.processInfo.systemUptime
    private var loggedCurrent = false
    private var isActive = false
    private var now: TimeInterval { Date().timeIntervalSince1970 }

    func activate() {
        guard !isActive, link != .example,
              ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil else { return }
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
        isActive = false
        invalidate()
        link = .starting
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
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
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
                      case let .fleet(value) = try await Relay.decode(data, after: nil),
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
                    let frame = try await Relay.decode(data, after: base)
                    guard let self, mine == self.generation, !Task.isCancelled else { return }
                    switch frame {
                    case .fleet(let value):
                        base = value
                        self.lastFrame = Date()
                        self.failures = 0
                        self.offer(value, fromSocket: true)
                    case .tick:
                        self.lastFrame = Date() // Does not make any position more recent.
                    case .trip(let trip, let arrivals):
                        if trip == self.lastTrip, trip == self.selected?.tripToRequest {
                            self.stops = arrivals.map(Stops.ready) ?? .unavailable
                        }
                    case .ignore: break
                    }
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
    }

    private func record(_ event: String) {
        let elapsed = Int((ProcessInfo.processInfo.systemUptime - started) * 1000)
        let age = fleet?.age(at: now) ?? -1
        log.info("\(event, privacy: .public) ready after \(elapsed) ms, source age \(age) s")
    }

    func select(_ id: String?) {
        selection = id
        requestStopsIfNeeded()
    }

    private func requestStopsIfNeeded() {
        let wanted = selected?.tripToRequest
        if link == .example {
            stops = wanted == nil ? .none : .ready([
                Arrival(id: 1, stop: "Colfax Ave & Broadway", time: now + 120, predicted: true),
                Arrival(id: 2, stop: "Colfax Ave & Lincoln St", time: now + 245, predicted: false)
            ])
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
    static func example() -> LiveModel {
        let model = LiveModel()
        let now = Date().timeIntervalSince1970
        let sample = [
            Vehicle(id: "6142", route: "15", trip: "sample", longitude: -104.989,
                    latitude: 39.7401, reported: now - 9, occupancy: 2, destination: "East Colfax",
                    guessedRoute: "", atGarage: false, delay: 180, uncertain: false),
            Vehicle(id: "6304", route: "", trip: "", longitude: -104.997,
                    latitude: 39.7481, reported: now - 22, occupancy: nil, destination: "Union Station",
                    guessedRoute: "FREE", atGarage: false, delay: nil, uncertain: false),
            Vehicle(id: "4001", route: "A", trip: "", longitude: -105.0006,
                    latitude: 39.753, reported: now - 165, occupancy: 1, destination: "Airport",
                    guessedRoute: "", atGarage: false, delay: nil, uncertain: false)
        ]
        model.fleet = Fleet(sequence: 1, sourceTime: now - 9,
                            vehicles: Dictionary(uniqueKeysWithValues: sample.map { ($0.id, $0) }),
                            routes: ["15": Route(label: "15", name: "East Colfax Avenue", isRail: false, colorKey: "15")])
        model.link = .example
        model.confirmed = true
        return model
    }
    #endif
}
