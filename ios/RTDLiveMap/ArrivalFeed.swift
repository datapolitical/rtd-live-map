import Foundation

// The app's second, small connection to the relay: predicted times at a few stops (the relay's "card" feed). It
// sends the stop ids to watch and gets back, every poll, the times at those stops. Predictions only, no alerts
// (public/arrival-feed.mjs). One of these for each use, like the website: the stops near the rider, a station,
// the stop whose card is open, so an answer for one can never be taken for another's.
@MainActor
final class ArrivalFeed {
    static let minDelay = 2.0
    static let maxDelay = 60.0

    private let session = URLSession(configuration: .ephemeral)
    private var socket: URLSessionWebSocketTask?
    private var reader: Task<Void, Never>?
    private var retry: Task<Void, Never>?
    private var ids: [String] = []
    private var wanted = false
    private var delay = ArrivalFeed.minDelay
    private var generation = 0
    private let onMessage: @MainActor (StopsMessage) -> Void
    var offline = false     // the sample screenshots never reach the relay

    init(onMessage: @escaping @MainActor (StopsMessage) -> Void) {
        self.onMessage = onMessage
    }

    // Watch these stop ids (sent now if the connection is open, and again on every reconnect).
    func watch(_ next: [String]) {
        if offline { return }
        if next == ids, wanted { return }
        ids = next
        wanted = !ids.isEmpty
        if !wanted { stop(); return }
        if let socket { send(on: socket) } else { open() }
    }

    func stop() {
        wanted = false
        generation += 1
        retry?.cancel()
        reader?.cancel()
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        ids = []
    }

    private func send(on ws: URLSessionWebSocketTask) {
        guard let data = try? JSONSerialization.data(withJSONObject: ["watch": ids, "alerts": false] as [String: Any]) else { return }
        let text = String(decoding: data, as: UTF8.self)
        Task { try? await ws.send(.string(text)) }
    }

    private func open() {
        guard wanted, socket == nil, let url = URL(string: "wss://live.chrisfnicholson.com/live/stream?gz=1&for=card") else { return }
        generation += 1
        let mine = generation
        let ws = session.webSocketTask(with: url)
        ws.maximumMessageSize = Relay.limit
        socket = ws
        ws.resume()
        send(on: ws)
        reader = Task { [weak self] in
            do {
                while !Task.isCancelled {
                    let data: Data
                    switch try await ws.receive() {
                    case .data(let bytes): data = bytes
                    case .string(let text): data = Data(text.utf8)
                    @unknown default: continue
                    }
                    let parsed = await ArrivalFeed.parse(data)
                    guard let self, self.generation == mine else { return }
                    guard let object = parsed else { continue }
                    self.delay = ArrivalFeed.minDelay
                    let received = Date().timeIntervalSince1970 * 1000
                    if let message = StopsMessage(object: object, receivedAt: received) { self.onMessage(message) }
                }
            } catch {
                guard let self, self.generation == mine else { return }
                self.gone()
            }
        }
    }

    // The connection ended: try again, backing off while it keeps failing.
    private func gone() {
        socket = nil
        guard wanted else { return }
        let wait = delay
        delay = min(delay * 2, Self.maxDelay)
        retry?.cancel()
        retry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(wait)) } catch { return }
            self?.open()
        }
    }

    // Off the main thread: inflate and read one frame; nil for anything that is not a message of ours.
    nonisolated static func parse(_ data: Data) async -> [String: Any]? {
        guard let bytes = try? Relay.unpack(data),
              let object = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any],
              object["kind"] as? String == "stops" else { return nil }
        return object
    }
}
