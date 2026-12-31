import Foundation

// One short question to the relay's stop feed: what is predicted at these stops. It opens a connection, asks
// once, takes the first answer and closes. No location or ride is sent: only public stop ids.
enum CardFeedClient {
    static let address = URL(string: "wss://live.chrisfnicholson.com/live/stream?gz=1&for=card")!

    static func observe(stopKey: String, stopIds: [String], timeout: TimeInterval = 8) async -> StopObservation? {
        let ids = Array(Set(stopIds.filter { !$0.isEmpty })).sorted().prefix(40)
        guard !ids.isEmpty,
              let ask = try? JSONSerialization.data(withJSONObject: ["watch": Array(ids), "alerts": false] as [String: Any])
        else { return nil }
        let session = URLSession(configuration: .ephemeral)
        let socket = session.webSocketTask(with: address)
        socket.maximumMessageSize = Relay.limit
        socket.resume()
        defer {
            socket.cancel(with: .goingAway, reason: nil)
            session.invalidateAndCancel()
        }
        do {
            try await socket.send(.string(String(decoding: ask, as: UTF8.self)))
            return try await withThrowingTaskGroup(of: StopObservation?.self) { group in
                group.addTask {
                    while !Task.isCancelled {
                        let data: Data
                        switch try await socket.receive() {
                        case .data(let bytes): data = bytes
                        case .string(let text): data = Data(text.utf8)
                        @unknown default: return nil
                        }
                        guard let plain = try? Relay.unpack(data), let answer = CardFeed.decode(plain) else { continue }
                        return CardFeed.observation(stopKey: stopKey, stopIds: Array(ids), answer: answer)
                    }
                    return nil
                }
                group.addTask {
                    try await Task.sleep(for: .seconds(timeout))
                    return nil
                }
                let first = try await group.next() ?? nil
                group.cancelAll()
                return first
            }
        } catch {
            return nil
        }
    }
}
