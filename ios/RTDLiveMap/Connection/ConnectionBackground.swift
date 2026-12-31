import Foundation
import ActivityKit
import UIKit

// One short question to the relay's light stop feed for the two stops of a followed pair, answered with the times for
// every trip at each. The same socket and the same ask as CardFeedClient.observe, but the whole answer is kept, because
// the pair's own rules (ConnectionNow) read it by trip. Only public stop ids are sent: never a position, never the ride.
extension CardFeedClient {
    static func answer(stopIds: [String], timeout: TimeInterval = 8) async -> CardFeed.Answer? {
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
            return try await withThrowingTaskGroup(of: CardFeed.Answer?.self) { group in
                group.addTask {
                    while !Task.isCancelled {
                        let data: Data
                        switch try await socket.receive() {
                        case .data(let bytes): data = bytes
                        case .string(let text): data = Data(text.utf8)
                        @unknown default: return nil
                        }
                        guard let plain = try? Relay.unpack(data), let answer = CardFeed.decode(plain) else { continue }
                        return answer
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

// Keeps the pair's Lock Screen card true while the phone is locked, the way BackgroundFollow does for a followed vehicle and
// by the same rules (FollowPolicy): coarse background location, started only from the foreground and only when location is
// already allowed (this never asks), at most two hours, and while hidden one light request for both stops every 30 seconds
// when either time is within ten minutes, otherwise every minute. The phone's position is never part of a request. When
// location is not allowed, or the two hours run out, nothing keeps the app running: the card is ended with "Not updated"
// for iOS to remove, and comes back as a new one when the app is opened again.
@MainActor
final class ConnectionBackground {
    private let cards: ConnectionActivities
    private let location: RiderLocation
    private let diagnostics: Diagnostics
    private(set) var startedAt: Date?
    private var foreground = true
    private var poller: Task<Void, Never>?
    private var limit: Task<Void, Never>?
    static let owner = "connection"

    var isRunning: Bool { startedAt != nil }

    init(cards: ConnectionActivities, location: RiderLocation, diagnostics: Diagnostics) {
        self.cards = cards
        self.location = location
        self.diagnostics = diagnostics
    }

    // Whenever what it depends on may have changed: the pair, the card, the location permission, the app going away or back.
    func sync(foreground: Bool) {
        self.foreground = foreground
        let following = cards.hasCard
        if let startedAt {
            if let reason = FollowPolicy.stopReason(followingVehicle: following, end: nil, startedAt: startedAt, now: Date(),
                                                    allowed: location.allowed) {
                stop(reason)
            }
            return
        }
        if FollowPolicy.shouldStart(followingVehicle: following, running: false, allowed: location.allowed, foreground: foreground) {
            start()
        }
    }

    private func start() {
        startedAt = Date()
        location.startBackground(owner: Self.owner)
        diagnostics.noteFollow("connection: coarse location on, light feed while locked")
        limit = Task { [weak self] in
            try? await Task.sleep(for: .seconds(FollowPolicy.hardLimit))
            guard !Task.isCancelled, let self else { return }
            self.sync(foreground: self.foreground)
        }
        poller = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                let wait = await self.pollOnce()
                try? await Task.sleep(for: .seconds(wait))
            }
        }
    }

    private func stop(_ reason: FollowPolicy.Reason) {
        poller?.cancel()
        limit?.cancel()
        poller = nil
        limit = nil
        startedAt = nil
        location.stopBackground(owner: Self.owner)
        diagnostics.noteFollow("connection stopped: \(reason.words)")
        if FollowPolicy.handsCardToSystem(reason: reason, foreground: foreground) {
            cards.handOff()
            diagnostics.noteFollow("connection card ended for iOS to remove")
        }
    }

    // One look at the two stops, only while the app is hidden. Returns the wait.
    private func pollOnce() async -> TimeInterval {
        sync(foreground: foreground)
        guard startedAt != nil else { return 60 }
        guard !foreground, let pair = cards.pair else { return 30 }
        let wait = ConnectionActivityPolicy.pollInterval(pair: pair, now: Date())
        let answer = await CardFeedClient.answer(stopIds: [pair.at.stopId, pair.to.stopId])
        guard !foreground, cards.pair?.mine.trip == pair.mine.trip, cards.pair?.theirs.trip == pair.theirs.trip else { return wait }
        let now = Date()
        switch ConnectionActivityPolicy.afterPoll(pair: pair, answer: answer, now: now) {
        case .push(let next, let state):
            diagnostics.notePoll(at: now)
            cards.pushFromBackground(pair: next, state: state)
        case .left(let state):
            cards.finishLeft(state)
        case .wait:
            break
        }
        return wait
    }
}
