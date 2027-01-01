import Foundation

// The rules for the Lock Screen card of "Will I make my connection?", as plain values so the tests can run them without
// a Lock Screen: when it starts, when it is updated, when it ends, what is left of a card on a relaunch, and what one look
// at the relay's light stop feed means for it. ConnectionActivities does what these say.

enum ConnectionCardAction: Equatable {
    case start(ConnectionActivityState)
    case update(ConnectionActivityState)
    case end                                   // the rider closed it or changed the connection: gone at once
    case endLeft(ConnectionActivityState)      // the other bus has left: one last update, removed about two minutes later
}

struct ConnectionCardPlan: Equatable {
    static let removalDelay: TimeInterval = 120   // a card that ended because the bus left stays this long
    static let pushEvery: TimeInterval = 45       // with the same answer, a newer report is sent after this long

    private(set) var up: String?                  // the pair whose card is on the Lock Screen
    private(set) var last: ConnectionActivityState?
    private(set) var sentAt: Date?                // when `last` was sent: the moment the card was drawn with it
    private(set) var answeredAt: Date?            // when the relay last answered about this pair, whether or not the card was sent again
    var dismissed: String?                        // the rider swiped this pair's card away: not started again
    var finished: String?                         // this pair's card ended because the other bus left

    // Where the pair stands now: what to do with the card. `key` is nil when nothing is followed; `state` is nil while there
    // is no answer to give. Then, when the last answer is more than two minutes old, the card is sent once more saying
    // "Not updated": iOS does not always draw a card again when its stale date passes, so the app says it itself.
    mutating func step(key: String?, state: ConnectionActivityState?, at now: Date = Date()) -> [ConnectionCardAction] {
        guard let key else {
            let had = up != nil
            up = nil
            last = nil
            sentAt = nil
            answeredAt = nil
            dismissed = nil
            finished = nil
            return had ? [.end] : []
        }
        var actions: [ConnectionCardAction] = []
        if let current = up, current != key {
            actions.append(.end)
            up = nil
            last = nil
            sentAt = nil
            answeredAt = nil
        }
        if let dismissed, dismissed != key { self.dismissed = nil }
        if let finished, finished != key { self.finished = nil }
        guard let state else { return actions + silent(at: now) }
        answered(state.reportedAt)
        if up == key {
            if state.state == .left {
                up = nil
                last = nil
                sentAt = nil
                answeredAt = nil
                finished = key
                actions.append(.endLeft(state))
            } else if Self.worthSending(last, state, sentAt: sentAt, at: now) {
                last = state
                sentAt = now
                actions.append(.update(state))
            }
            return actions
        }
        // Not up: started once, and never again for a pair the rider swiped away or whose bus has gone.
        guard dismissed != key, finished != key, Self.startable(state) else { return actions }
        up = key
        last = state
        sentAt = now
        actions.append(.start(state))
        return actions
    }

    // The relay answered about this pair at `date`. Only the newest is kept.
    mutating func answered(_ date: Date?) {
        guard let date else { return }
        if let before = answeredAt, before >= date { return }
        answeredAt = date
    }

    // A fresh answer found while the phone is locked: send it when it is worth sending (the same rules as the app's own look).
    mutating func heard(_ state: ConnectionActivityState, at now: Date = Date()) -> [ConnectionCardAction] {
        answered(state.reportedAt)
        guard up != nil, Self.worthSending(last, state, sentAt: sentAt, at: now) else { return [] }
        last = state
        sentAt = now
        return [.update(state)]
    }

    // Nothing true to say: no answer, or no answer in time. When the last answer is more than two minutes old and the card does
    // not say so yet, it is sent once as "Not updated". A fresh answer after that puts the normal card back (it is a change,
    // so `worthSending` sends it at once).
    mutating func silent(at now: Date = Date()) -> [ConnectionCardAction] {
        guard up != nil, let shown = ConnectionActivityPolicy.notUpdated(card: last, answeredAt: answeredAt, now: now) else { return [] }
        last = shown
        sentAt = now
        return [.update(shown)]
    }

    // Something true to say and the other bus still to come: a card could be put up for this.
    static func startable(_ state: ConnectionActivityState?) -> Bool {
        guard let state else { return false }
        return state.state != .left && state.state != .waiting && state.reportedAt != nil
    }

    // A pair is followed, no card is up and one could be: the app's card then says so and offers to put it up ("Show it"). Not
    // while Live Activities are off (a line says that), not once the other bus has left, not while there is nothing true to say.
    func offers(key: String?, state: ConnectionActivityState?, enabled: Bool) -> Bool {
        guard let key, enabled, up == nil, finished != key else { return false }
        return Self.startable(state)
    }

    // Why no card is up, in words for the Diagnostics; nil when one is up or nothing is followed (or when it is only a matter
    // of the next look, which starts it).
    func whyNot(key: String?, state: ConnectionActivityState?, enabled: Bool, dismissedWhy: String?) -> String? {
        guard let key, up == nil else { return nil }
        if !enabled { return "Live Activities are turned off for this app" }
        if finished == key || state?.state == .left { return "the other bus has left" }
        if dismissed == key { return dismissedWhy ?? "it was swiped away or replaced earlier" }
        if !Self.startable(state) { return "no answer about the pair yet" }
        return nil
    }

    // The rider swiped the card away: following goes on in the app and the card is not started again for this pair.
    mutating func swiped() {
        if let up { dismissed = up }
        up = nil
        last = nil
        sentAt = nil
        answeredAt = nil
    }

    // The app ended the card itself for iOS to remove: the pair is still followed, and a card comes back when the app does.
    mutating func handedOff() {
        up = nil
        last = nil
        sentAt = nil
        answeredAt = nil
    }

    // The other bus has left and the card was ended for it.
    mutating func finishedLeft() {
        if let up { finished = up }
        up = nil
        last = nil
        sentAt = nil
        answeredAt = nil
    }

    // The card could not start: not tried again for this pair.
    mutating func startFailed() {
        if let up { dismissed = up }
        up = nil
        last = nil
        sentAt = nil
        answeredAt = nil
    }

    // A card found on a relaunch is the one for this pair.
    mutating func adopted(key: String, state: ConnectionActivityState) {
        up = key
        last = state
        sentAt = nil      // when it was drawn is not known
        answeredAt = state.reportedAt
    }

    // A change in the answer is sent at once; the same answer again only when its report is a good deal newer, so the
    // stale date keeps moving without an update every few seconds. "You're there" also says how many minutes are left before
    // the other bus goes, in plain text that is only as new as the moment the card was drawn: so it is sent again as soon as
    // that number is not the one the card shows (`sentAt` is when it was drawn, `now` is when this is asked). With that, the
    // line is at most as old as the time between two looks at the relay, which is under a minute while the app can run.
    static func worthSending(_ last: ConnectionActivityState?, _ next: ConnectionActivityState, sentAt: Date? = nil,
                             at now: Date = Date()) -> Bool {
        guard let last else { return true }
        if last.state != next.state || last.who != next.who || last.arrive != next.arrive || last.leave != next.leave
            || last.notUpdated != next.notUpdated { return true }
        if next.state == .there {
            guard let sentAt else { return true }
            if last.waitMinutes(at: sentAt) != next.waitMinutes(at: now) { return true }
        }
        guard let before = last.reportedAt, let after = next.reportedAt else { return last.reportedAt != next.reportedAt }
        return after.timeIntervalSince(before) >= pushEvery
    }
}

// A card found on the Lock Screen when the app starts, and what to do with each.
struct ConnectionFound: Equatable {
    var id: String
    var key: String
    var live: Bool        // active or stale; false when it has ended (and may still be showing until iOS removes it)
}

struct ConnectionAdoption: Equatable {
    var keep: String?     // the card to carry on with
    var end: [String]     // every other one, ended at once: there is never more than one
    var dismiss: Bool     // the pair's card is gone and was not removed by its time: the rider swiped it away
}

// What the phone keeps about the card: only which pair's card was swiped away or finished, and, while the app has ended a
// card for iOS to remove, which pair's and when. No position, nothing sent anywhere. Erased when the pair is closed.
struct ConnectionCardMemory: Codable, Equatable {
    var dismissed: String?
    var finished: String?
    var handoffKey: String?
    var handoffRemoval: Date?

    static let key = "connection.card.v1"

    static func load(_ defaults: UserDefaults = .standard) -> ConnectionCardMemory {
        guard let data = defaults.data(forKey: key), let value = try? JSONDecoder().decode(ConnectionCardMemory.self, from: data) else {
            return ConnectionCardMemory()
        }
        return value
    }

    func save(to defaults: UserDefaults = .standard) {
        if self == ConnectionCardMemory() { defaults.removeObject(forKey: Self.key); return }
        if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.key) }
    }
}

enum ConnectionActivityPolicy {
    // MARK: Building the card

    static func info(pair: ConnectionPair, mine: Route, theirs: Route) -> ConnectionInfo {
        let first = Paint(mine.colorKey)
        let second = Paint(theirs.colorKey)
        return ConnectionInfo(mineTrip: pair.mine.trip, theirsTrip: pair.theirs.trip, mineRoute: mine.label, mineFill: first.fill.rideHex,
                              mineInk: first.ink.rideHex, mineRail: mine.isRail, theirsRoute: theirs.label, theirsFill: second.fill.rideHex,
                              theirsInk: second.ink.rideHex, theirsRail: theirs.isRail,
                              stopName: RideWords.shorten(pair.at.stopName, limit: RideWords.stopLimit),
                              gate: RideWords.shorten(pair.to.gate, limit: 24), walk: pair.walk)
    }

    // The state at pick, before the relay has said anything: the times the list showed a moment ago.
    static func pickedNow(_ pair: ConnectionPair) -> ConnectionNow {
        ConnectionNow(state: .coming, who: nil, arrive: pair.arrive, leave: pair.leave,
                      spare: Connection.jsRound(pair.leave - pair.arrive - pair.walk), wait: nil)
    }

    // The state to show for what the app's card says now. nil while there is no answer, except just after the pair was picked
    // (the answer is then the one the list gave) and only before a card is up.
    static func state(now: ConnectionNow?, pair: ConnectionPair?, answeredAt: Date?, cardUp: Bool, at date: Date) -> ConnectionActivityState? {
        guard let pair, let now else { return nil }
        if now.state != .waiting { return ConnectionActivityState(now, reportedAt: answeredAt) }
        guard !cardUp, let answeredAt, date.timeIntervalSince(answeredAt) <= ConnectionActivityState.freshSeconds else { return nil }
        return ConnectionActivityState(pickedNow(pair), reportedAt: answeredAt)
    }

    // MARK: A card left from an earlier run

    static func adopt(key: String?, found: [ConnectionFound], vehicleCardUp: Bool, memory: ConnectionCardMemory,
                      now: Date) -> ConnectionAdoption {
        let all = found.map(\.id)
        guard let key else { return ConnectionAdoption(keep: nil, end: all, dismiss: false) }
        // One card at a time: a followed vehicle's card is the rider's later choice, or the one they kept.
        if vehicleCardUp { return ConnectionAdoption(keep: nil, end: all, dismiss: true) }
        if let match = found.first(where: { $0.live && $0.key == key }) {
            return ConnectionAdoption(keep: match.id, end: all.filter { $0 != match.id }, dismiss: false)
        }
        // The app ended a card for iOS to remove at a set time, and it is gone before then: the rider swiped it away.
        let swiped = memory.handoffKey == key && (memory.handoffRemoval.map { $0 > now } ?? false) && !found.contains { $0.key == key }
        return ConnectionAdoption(keep: nil, end: all, dismiss: swiped)
    }

    // MARK: Nothing true to say

    // What to send when the last answer is more than two minutes old and the card does not say so yet: the same times as the card
    // has, "Not updated", as of the last answer. nil when there is nothing to send: no card, the other bus has left (a fact that
    // does not age), the card already says so, or the last answer is still new. `answeredAt` is when the relay last answered
    // (a newer answer than the one the card was drawn with, when the card was not sent again).
    static func notUpdated(card: ConnectionActivityState?, answeredAt: Date?, now: Date) -> ConnectionActivityState? {
        guard let card, !card.notUpdated, card.state != .left else { return nil }
        let answered = [answeredAt, card.reportedAt].compactMap { $0 }.max()
        if let answered, now.timeIntervalSince(answered) <= ConnectionActivityState.freshSeconds { return nil }
        var shown = handedOff(card)
        shown.reportedAt = answered
        return shown
    }

    // MARK: When the app can no longer update the card

    // The card's last content, saying so: "Not updated" with the last known times, not the last answer.
    static func handedOff(_ state: ConnectionActivityState) -> ConnectionActivityState {
        var last = state
        last.notUpdated = true
        return last
    }

    enum Removal: Equatable { case immediately, at(Date) }

    // Two minutes after the other bus's time, within the four hours iOS allows; at once when that has passed.
    static func removal(for state: ConnectionActivityState, now: Date) -> Removal {
        let due = Date(timeIntervalSince1970: state.leave).addingTimeInterval(ConnectionCardPlan.removalDelay)
        if due <= now { return .immediately }
        return .at(min(due, now.addingTimeInterval(RideActivityFeed.dismissalWindow)))
    }

    // MARK: Looking while the phone is locked

    // The relay's light answer for the two stops, as the message the app's own card reads.
    static func message(from answer: CardFeed.Answer, receivedAt now: Date) -> StopsMessage {
        var stops: [String: StopTimes] = [:]
        for (id, stop) in answer.stops {
            stops[id] = StopTimes(times: stop.times.map { StopCall(trip: $0.trip, time: $0.seconds, route: $0.route) }, skipped: stop.skipped)
        }
        return StopsMessage(at: answer.at * 1000, feed: answer.feed ?? answer.at, stops: stops, problem: false,
                            receivedAt: now.timeIntervalSince1970 * 1000)
    }

    enum Poll: Equatable {
        case push(ConnectionPair, ConnectionActivityState)   // a fresh answer: show it (with the pair's times as they are now)
        case left(ConnectionActivityState)                   // the other bus has gone
        case wait                                            // no answer, or an old one: nothing true to say (see `silent`)
    }

    static func afterPoll(pair: ConnectionPair, answer: CardFeed.Answer?, now: Date) -> Poll {
        // An answer more than two minutes old says nothing new: the card is marked "Not updated" once the last good answer is as old.
        guard let answer, now.timeIntervalSince1970 - answer.at <= ConnectionActivityState.freshSeconds else { return .wait }
        let message = message(from: answer, receivedAt: now)
        let ms = now.timeIntervalSince1970 * 1000
        let result = Connection.connectionNow(pair, message, nowMs: ms)
        let reported = Date(timeIntervalSince1970: min(answer.at, now.timeIntervalSince1970))
        switch result.state {
        case .waiting:
            return .wait
        case .left:
            return .left(ConnectionActivityState(result, reportedAt: reported))
        case .coming, .there:
            var next = pair
            next.arrive = result.arrive
            next.leave = result.leave
            return .push(next, ConnectionActivityState(result, reportedAt: reported))
        case .skipped, .unknown:
            return .push(pair, ConnectionActivityState(result, reportedAt: reported))
        }
    }

    // Every 30 seconds when either time is within ten minutes, otherwise every minute: the same as a followed vehicle.
    static func pollInterval(pair: ConnectionPair, now: Date) -> TimeInterval {
        FollowPolicy.pollInterval(secondsToStop: min(pair.arrive, pair.leave) - now.timeIntervalSince1970)
    }
}
