import Foundation

// Keeps a followed vehicle's Live Activity updating while the phone is locked, without push and without any server
// of ours: while (and only while) the rider follows a vehicle, the app asks for coarse background location, which is
// what lets iOS keep it running. While hidden it asks the relay's light per-stop feed (CardFeedClient) for this one
// trip's times instead of the whole fleet stream. The phone's position is never part of any request.
//
// The rules for when this starts and stops, and what happens to the card when nothing keeps the app running, are plain
// functions here so the tests can run them.
enum FollowPolicy {
    static let hardLimit: TimeInterval = 7200     // two hours, whatever else happens

    enum Reason: String, Equatable {
        case arrived, unfollowed, dismissed, tripEnded, timeLimit, permission

        var words: String {
            switch self {
            case .arrived: return "the vehicle reached your stop"
            case .unfollowed: return "you stopped following"
            case .dismissed: return "the Live Activity was dismissed"
            case .tripEnded: return "the trip ended"
            case .timeLimit: return "the 2-hour limit was reached"
            case .permission: return "location was turned off"
            }
        }
    }

    // Starts only from the foreground (iOS requires background location to be started while the app is open), when the
    // rider follows a vehicle and has allowed location.
    static func shouldStart(followingVehicle: Bool, running: Bool, allowed: Bool, foreground: Bool) -> Bool {
        followingVehicle && !running && allowed && foreground
    }

    static func stopReason(followingVehicle: Bool, end: RideActivities.EndReason?, startedAt: Date, now: Date,
                           allowed: Bool) -> Reason? {
        if !followingVehicle {
            switch end {
            case .arrived: return .arrived
            case .tripEnded: return .tripEnded
            case .dismissed: return .dismissed
            case .unfollowed, .none: return .unfollowed
            }
        }
        if !allowed { return .permission }
        if now.timeIntervalSince(startedAt) >= hardLimit { return .timeLimit }
        return nil
    }

    // Background following stopped while the app is not on screen, because the 2 hours ran out or location was turned
    // off: nothing keeps the app running any more, so the card is ended for iOS to remove. In the foreground the app
    // can still update it, and going to the background hands it over then.
    static func handsCardToSystem(reason: Reason, foreground: Bool) -> Bool {
        !foreground && (reason == .timeLimit || reason == .permission)
    }

    // The app goes to the background: with a card up and no background following running (location refused or off, or a
    // card that is not for a vehicle), nothing will update it, so it is handed to iOS to remove after the stop's time.
    static func handsCardOnBackground(hasCard: Bool, backgroundRunning: Bool) -> Bool {
        hasCard && !backgroundRunning
    }

    // While hidden: every 30 seconds in the last ten minutes before the rider's stop, otherwise every minute. One
    // request is one small WebSocket exchange for one stop (a few kilobytes), so the most it can use is about
    // 120 requests an hour.
    static func pollInterval(secondsToStop: TimeInterval?) -> TimeInterval {
        if let secondsToStop, secondsToStop <= 600 { return 30 }
        return 60
    }

    // The card's big minutes are plain text, drawn when the card is sent (RideBigText). True when a card sent at `since`
    // reads a different number of minutes at `now`: only a live answer with a time to count to has any.
    static func minuteChanged(_ state: RideActivityState, since: Date, now: Date) -> Bool {
        guard state.basis == .live, !state.canceled, !state.handedOff, state.arrivedAt == nil,
              let predicted = state.predicted else { return false }
        return RideWords.minutes(predicted.timeIntervalSince(since)) != RideWords.minutes(predicted.timeIntervalSince(now))
    }

    // Between two looks at RTD's feed the app still checks, every 30 seconds at the most, whether the card's minute has
    // changed.
    static let minuteCheck: TimeInterval = 30
}

@MainActor
final class BackgroundFollow {
    private let activities: RideActivities
    private let location: RiderLocation
    private let diagnostics: Diagnostics
    private(set) var startedAt: Date?
    private var foreground = true
    private var poller: Task<Void, Never>?
    private var limit: Task<Void, Never>?

    var isRunning: Bool { startedAt != nil }

    init(activities: RideActivities, location: RiderLocation, diagnostics: Diagnostics) {
        self.activities = activities
        self.location = location
        self.diagnostics = diagnostics
    }

    // Called whenever what it depends on may have changed: the followed vehicle, the location permission, the app
    // going to the foreground or away.
    func sync(foreground: Bool) {
        self.foreground = foreground
        let following = activities.followed.map { !$0.vehicleId.isEmpty } ?? false
        if let startedAt {
            if let reason = FollowPolicy.stopReason(followingVehicle: following, end: activities.lastEnd, startedAt: startedAt,
                                                    now: Date(), allowed: location.allowed) {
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
        location.startBackground()
        diagnostics.noteFollow("started: coarse location on, light feed while locked")
        limit = Task { [weak self] in
            try? await Task.sleep(for: .seconds(FollowPolicy.hardLimit))
            guard !Task.isCancelled, let self else { return }
            self.sync(foreground: self.foreground)
        }
        poller = Task { [weak self] in
            var nextLook = Date()
            while !Task.isCancelled {
                guard let self else { return }
                if Date() >= nextLook {
                    let wait = await self.pollOnce()
                    nextLook = Date().addingTimeInterval(wait)
                } else if !self.foreground {
                    // RTD's feed is not asked again yet, but the card's minute may have changed.
                    self.activities.refreshMinutes()
                }
                try? await Task.sleep(for: .seconds(max(1, min(FollowPolicy.minuteCheck, nextLook.timeIntervalSinceNow))))
            }
        }
    }

    private func stop(_ reason: FollowPolicy.Reason) {
        poller?.cancel()
        limit?.cancel()
        poller = nil
        limit = nil
        startedAt = nil
        location.stopBackground()
        diagnostics.noteFollow("stopped: \(reason.words)")
        if FollowPolicy.handsCardToSystem(reason: reason, foreground: foreground) {
            activities.handOff()
            diagnostics.noteFollow("card ended for iOS to remove")
        }
    }

    // One look at the followed trip's time at the rider's stop, only while the app is hidden. Returns the wait. What the
    // look means is RideActivityFeed.afterPoll; the clock alone ends the card when no answer comes (or an old one).
    private func pollOnce() async -> TimeInterval {
        sync(foreground: foreground)
        guard startedAt != nil else { return 60 }
        guard !foreground, let followed = activities.followed, !followed.vehicleId.isEmpty,
              let previous = activities.lastSentState else { return 30 }
        let target = previous.predicted ?? previous.scheduled
        let wait = FollowPolicy.pollInterval(secondsToStop: target.map { $0.timeIntervalSince(Date()) })
        // Without the rider's stop (not known since the app opened) only the clock can tell.
        var observation: StopObservation?
        if let row = activities.targetRow, !row.stopId.isEmpty {
            observation = await CardFeedClient.observe(stopKey: row.stopId, stopIds: [row.stopId])
        }
        guard !foreground, activities.followed?.tripId == followed.tripId else { return wait }
        let now = Date()
        switch RideActivityFeed.afterPoll(observation: observation, tripId: followed.tripId, previous: previous, now: now) {
        case .push(let next):
            diagnostics.notePoll(at: now)
            activities.push(next)
            activities.refreshMinutes(now: now)
        case .arrived(let last, let time, let after):
            activities.stop(reason: .arrived, final: RideActivityFeed.arrived(last, at: time, now: now), after: after)
        case .tripEnded:
            activities.stop(reason: .tripEnded)
        case .wait:
            activities.flagOld(now: now)
            activities.refreshMinutes(now: now)
        }
        return wait
    }
}
