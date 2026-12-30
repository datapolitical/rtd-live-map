import Foundation

// Keeps a followed vehicle's Live Activity updating while the phone is locked, without push and without any server
// of ours: while (and only while) the rider follows a vehicle, the app asks for coarse background location, which is
// what lets iOS keep it running. While hidden it asks the relay's light per-stop feed (CardFeedClient) for this one
// trip's times instead of the whole fleet stream. The phone's position is never part of any request.
//
// The rules for when this starts and stops are plain functions here so the tests can run them.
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

    // While hidden: every 30 seconds in the last ten minutes before the rider's stop, otherwise every minute. One
    // request is one small WebSocket exchange for one stop (a few kilobytes), so the most it can use is about
    // 120 requests an hour.
    static func pollInterval(secondsToStop: TimeInterval?) -> TimeInterval {
        if let secondsToStop, secondsToStop <= 600 { return 30 }
        return 60
    }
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
        location.stopBackground()
        diagnostics.noteFollow("stopped: \(reason.words)")
    }

    // One look at the followed trip's time at the rider's stop, only while the app is hidden. Returns the wait.
    private func pollOnce() async -> TimeInterval {
        sync(foreground: foreground)
        guard startedAt != nil else { return 60 }
        guard !foreground, let followed = activities.followed, !followed.vehicleId.isEmpty,
              let previous = activities.lastSentState, let row = activities.targetRow, !row.stopId.isEmpty else { return 30 }
        let target = previous.predicted ?? previous.scheduled
        let wait = FollowPolicy.pollInterval(secondsToStop: target.map { $0.timeIntervalSince(Date()) })
        let observation = await CardFeedClient.observe(stopKey: row.stopId, stopIds: [row.stopId])
        guard !foreground, activities.followed?.tripId == followed.tripId else { return wait }
        let now = Date()
        if let next = RideActivityFeed.background(from: observation, tripId: followed.tripId, previous: previous, now: now) {
            if next.role != .next, !next.canceled, let time = next.predicted ?? next.scheduled,
               now.timeIntervalSince(time) > RideActivityFeed.arrivedGrace {
                activities.stop(reason: .arrived, final: RideActivityFeed.arrived(next, at: time, now: now), after: 120)
            } else {
                diagnostics.notePoll(at: now)
                activities.push(next)
            }
        } else if let observation, observation.isFresh(at: now), let time = previous.predicted ?? previous.scheduled {
            // The answer is fresh and no longer lists this trip at the stop: past the stop, or the trip is over.
            if previous.role != .next, now.timeIntervalSince(time) > RideActivityFeed.arrivedGrace {
                activities.stop(reason: .arrived, final: RideActivityFeed.arrived(previous, at: time, now: now), after: 120)
            } else if now.timeIntervalSince(time) > RideActivityFeed.missingLimit {
                activities.stop(reason: .tripEnded)
            }
        }
        return wait
    }
}
