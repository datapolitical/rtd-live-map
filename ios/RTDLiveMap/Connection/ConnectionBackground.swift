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
                        // A socket that was ended (by the time limit below, or by a failure) answers nothing.
                        guard let message = try? await socket.receive() else { return nil }
                        switch message {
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
                    // Ends the socket when the time is up, or when the whole look is given up: `receive()` does not stop for
                    // either by itself, and the group waits for it, so a request that hangs would hold the look for ever.
                    try? await Task.sleep(for: .seconds(timeout))
                    socket.cancel(with: .goingAway, reason: nil)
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
//
// The app looks at the clock every ten seconds, and a request never holds that up: it runs on its own and is given up after
// twenty. So when the answers stop (no reply, an old reply, a failed request, a request that never ends) the card is marked
// "Not updated" within about ten seconds of its last answer being two minutes old. iOS is meant to do that itself when the
// card's stale date comes but does not always draw the card again then, so the app does not rely on it.
@MainActor
final class ConnectionBackground {
    private let cards: ConnectionActivities
    private let location: RiderLocation
    private let diagnostics: Diagnostics
    private let allowed: () -> Bool
    private let feed: ([String]) async -> CardFeed.Answer?
    private(set) var startedAt: Date?
    private var foreground = true
    private var beat: Task<Void, Never>?
    private var limit: Task<Void, Never>?
    private var look: Task<Void, Never>?          // the request that is out, if any
    private var lookBegan: Date?
    private var lookId = 0                         // which request is the current one; a given-up request answers to nobody
    private var nextLook = Date.distantPast
    static let owner = "connection"
    static let beatSeconds: TimeInterval = 10      // how often the app looks at the clock (and so how late "Not updated" can be)
    static let lookLimit: TimeInterval = 20        // a request still out after this long is given up

    var isRunning: Bool { startedAt != nil }

    init(cards: ConnectionActivities, location: RiderLocation, diagnostics: Diagnostics, allowed: @escaping () -> Bool,
         feed: @escaping ([String]) async -> CardFeed.Answer?) {
        self.cards = cards
        self.location = location
        self.diagnostics = diagnostics
        self.allowed = allowed
        self.feed = feed
    }

    // Whenever what it depends on may have changed: the pair, the card, the location permission, the app going away or back.
    func sync(foreground: Bool) {
        self.foreground = foreground
        let following = cards.hasCard
        if let startedAt {
            if let reason = FollowPolicy.stopReason(followingVehicle: following, end: nil, startedAt: startedAt, now: Date(),
                                                    allowed: allowed()) {
                stop(reason)
            }
            return
        }
        if FollowPolicy.shouldStart(followingVehicle: following, running: false, allowed: allowed(), foreground: foreground) {
            start()
        }
    }

    private func start() {
        startedAt = Date()
        nextLook = Date.distantPast
        location.startBackground(owner: Self.owner)
        diagnostics.noteFollow("connection: coarse location on, light feed while locked")
        limit = Task { [weak self] in
            try? await Task.sleep(for: .seconds(FollowPolicy.hardLimit))
            guard !Task.isCancelled, let self else { return }
            self.sync(foreground: self.foreground)
        }
        beat = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                self.tick()
                try? await Task.sleep(for: .seconds(Self.beatSeconds))
            }
        }
    }

    private func stop(_ reason: FollowPolicy.Reason) {
        beat?.cancel()
        limit?.cancel()
        giveUpLook()
        beat = nil
        limit = nil
        startedAt = nil
        location.stopBackground(owner: Self.owner)
        diagnostics.noteFollow("connection stopped: \(reason.words)")
        if FollowPolicy.handsCardToSystem(reason: reason, foreground: foreground) {
            cards.handOff()
            diagnostics.noteFollow("connection card ended for iOS to remove")
        }
    }

    private func giveUpLook() {
        lookId += 1
        look?.cancel()
        look = nil
        lookBegan = nil
    }

    // Every ten seconds, only while the app is hidden: start a look when it is time (and none is out), give up one that has
    // been out too long, and say "Not updated" when the last answer has got old. Nothing here waits for the network.
    func tick(now: Date = Date()) {
        sync(foreground: foreground)
        guard startedAt != nil, !foreground, let pair = cards.pair else { return }
        if let began = lookBegan, now.timeIntervalSince(began) > Self.lookLimit { giveUpLook() }
        if look == nil, now >= nextLook {
            nextLook = now.addingTimeInterval(ConnectionActivityPolicy.pollInterval(pair: pair, now: now))
            lookBegan = now
            lookId += 1
            let id = lookId
            look = Task { [weak self] in
                guard let self else { return }
                await self.lookOnce(pair, id: id)
            }
        }
        cards.quietFromBackground(now: now)
    }

    // One look at the two stops.
    private func lookOnce(_ pair: ConnectionPair, id: Int) async {
        let answer = await feed([pair.at.stopId, pair.to.stopId])
        guard id == lookId else { return }
        look = nil
        lookBegan = nil
        guard startedAt != nil, !foreground, cards.pair?.mine.trip == pair.mine.trip, cards.pair?.theirs.trip == pair.theirs.trip else { return }
        let now = Date()
        switch ConnectionActivityPolicy.afterPoll(pair: pair, answer: answer, now: now) {
        case .push(let next, let state):
            diagnostics.notePoll(at: now)
            cards.pushFromBackground(pair: next, state: state)
        case .left(let state):
            cards.finishLeft(state)
        case .wait:
            cards.quietFromBackground(now: now)
        }
    }
}
