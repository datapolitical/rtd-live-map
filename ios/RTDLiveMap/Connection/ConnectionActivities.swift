import Foundation
import Combine
import ActivityKit
import UIKit

// What the connection model tells the Lock Screen card, and what it asks of it. The tests use their own copy.
struct ConnectionCardInput: Equatable {
    var pair: ConnectionPair?
    var now: ConnectionNow?
    var answeredAt: Date?         // when the relay last answered about this pair
    var info: ConnectionInfo?
}

@MainActor
protocol ConnectionCards: AnyObject {
    var note: ((String?) -> Void)? { get set }
    var offer: ((Bool) -> Void)? { get set }        // true while the card is not up and could be ("Show it")
    func sync(_ input: ConnectionCardInput)
    func setForeground(_ on: Bool)
    func wentToBackground()
    func vehicleCardStarted()
    func showCard()                                 // the rider asked for it
}

// The Live Activity for the pair being followed. It starts by itself when the pair is picked (no setting, no extra tap),
// stays true while the app can run, and is ended when the rider closes or changes the connection or the other bus has
// left. One card at a time: starting this one ends a followed vehicle's card, and following a vehicle ends this one (the
// pair is still followed in the app). If the rider swipes the card away it is not started again for that pair, and the app's
// own card says so and offers to put it up again ("Show it"); nothing is left unsaid, and each start, each reason for not
// starting and each end is one line in the Diagnostics. What the
// card should do at each moment is ConnectionCardPlan; the words on it are ConnectionCardText, the same ones the app's
// own card uses. A card the app starts by itself for a usual trip, or that iOS starts at a set time, does not end this one:
// only a vehicle the rider follows by hand does (AutomaticCards).
@MainActor
final class ConnectionActivities: ConnectionCards {
    private var plan = ConnectionCardPlan()
    private var activity: Activity<ConnectionActivityAttributes>?
    private var handed: (activity: Activity<ConnectionActivityAttributes>, key: String, removal: Date)?
    private var watcher: Task<Void, Never>?
    private var memory: ConnectionCardMemory
    private var adopted = false
    private var foreground = true
    private var lastNote: String?
    private var failure: String?          // why a card could not start, until the pair is closed
    private var lastInfo: ConnectionInfo?
    private var answerable: ConnectionActivityState?   // what a card could start with now; nil while there is nothing true to say
    private var awaitingSync = false                   // back from the background: the card is looked at again before anything is offered
    private var dismissedWhy: String?                  // why `plan.dismissed` is set, in words for the Diagnostics
    private var saidNot: String?                       // the reason for no card last written, so that it is written once
    private var lastOffer = false
    private(set) var pair: ConnectionPair?
    private(set) var lastState: ConnectionActivityState?
    private var lastSentAt: Date?             // when `lastState` was sent, so the minutes in "You're there" can be kept true
    private let defaults: UserDefaults
    private let vehicleCardUp: () -> Bool
    private let handCardUp: () -> Bool
    private let endVehicleCard: () -> Void
    private let allowed: () -> Bool
    private let activitiesOn: () -> Bool
    private let diagnostics: Diagnostics
    private var background: ConnectionBackground?
    var note: ((String?) -> Void)?
    var offer: ((Bool) -> Void)?

    var hasCard: Bool { plan.up != nil }
    var enabled: Bool { activitiesOn() }

    // `vehicleCardUp`: any followed card is up (starting this one ends it). `handCardUp`: one the rider started by hand is up,
    // which is the only kind that replaces this card (the same as `vehicleCardUp` when not given). `allowed` and `feed` are
    // the location permission and the relay's light feed; the Lock Screen check gives its own to follow made-up buses with a
    // feed that stops answering, so the card it draws is the one this code makes. `activitiesOn` is the system's setting for
    // Live Activities (the tests give their own).
    init(location: RiderLocation, diagnostics: Diagnostics, defaults: UserDefaults = .standard,
         vehicleCardUp: @escaping () -> Bool, handCardUp: (() -> Bool)? = nil, endVehicleCard: @escaping () -> Void,
         allowed: (() -> Bool)? = nil, activitiesOn: (() -> Bool)? = nil,
         feed: @escaping ([String]) async -> CardFeed.Answer? = { await CardFeedClient.answer(stopIds: $0) }) {
        self.defaults = defaults
        self.memory = ConnectionCardMemory.load(defaults)
        self.vehicleCardUp = vehicleCardUp
        self.handCardUp = handCardUp ?? vehicleCardUp
        self.endVehicleCard = endVehicleCard
        let permission = allowed ?? { location.allowed }
        self.allowed = permission
        self.activitiesOn = activitiesOn ?? { ActivityAuthorizationInfo().areActivitiesEnabled }
        self.diagnostics = diagnostics
        self.background = ConnectionBackground(cards: self, location: location, diagnostics: diagnostics, allowed: permission, feed: feed)
        plan.dismissed = memory.dismissed
        plan.finished = memory.finished
        location.objectWillChange.sink { [weak self] _ in
            DispatchQueue.main.async { self?.background?.sync(foreground: self?.foreground ?? true); self?.updateNote() }
        }.store(in: &bag)
    }

    private var bag = Set<AnyCancellable>()

    // MARK: From the connection model

    func sync(_ input: ConnectionCardInput) {
        awaitingSync = false
        adoptIfNeeded(key: input.info?.key)
        resumeCheck()
        pair = input.pair
        lastInfo = input.info
        let state = ConnectionActivityPolicy.state(now: input.now, pair: input.pair, answeredAt: input.answeredAt,
                                                   cardUp: plan.up != nil, at: Date())
        // Live Activities off: following still works, and one short line says so.
        let startable = enabled || plan.up != nil
        let usable = startable ? state : nil
        let actions = plan.step(key: input.info?.key, state: usable)
        for action in actions { perform(action, info: input.info) }
        answerable = usable
        noteWhyNot()
        if input.info == nil {
            failure = nil
            dismissedWhy = nil
            memory = ConnectionCardMemory()
            memory.save(to: defaults)
        } else {
            persist()
        }
        background?.sync(foreground: foreground)
        updateNote()
    }

    func setForeground(_ on: Bool) {
        if on, !foreground { awaitingSync = true }
        foreground = on
        background?.sync(foreground: on)
        updateNote()
    }

    // The app is in the background: with nothing keeping it running, nothing will update the card.
    func wentToBackground() {
        guard plan.up != nil, !(background?.isRunning ?? false) else { return }
        say("gone: ended for iOS to remove, the app went to the background and nothing keeps it running")
        handOff()
    }

    // The rider followed a vehicle: its card replaces this one. The pair goes on in the app; this card is not started again.
    // With no card up yet (the first answer has not come) the card is not started later over the vehicle's.
    func vehicleCardStarted() {
        if plan.up == nil {
            if let key = lastInfo?.key, plan.finished != key {
                plan.dismissed = key
                dismissedWhy = "the vehicle you followed has your Lock Screen"
                persist()
                noteWhyNot()
                updateNote()
            }
            return
        }
        plan.swiped()
        dismissedWhy = "the vehicle you followed has your Lock Screen"
        endNow("replaced by the vehicle you followed")
        persist()
        saidNot = plan.whyNot(key: lastInfo?.key, state: answerable, enabled: enabled, dismissedWhy: dismissedWhy)
        updateNote()
    }

    // The rider asked for the card ("Show it"): it is started again at the next look, which the model makes at once.
    func showCard() {
        guard lastInfo != nil else { return }
        plan.dismissed = nil
        dismissedWhy = nil
        failure = nil
        saidNot = nil
        say("you asked for it on your Lock Screen")
        persist()
    }

    // MARK: Doing it

    private func perform(_ action: ConnectionCardAction, info: ConnectionInfo?) {
        switch action {
        case .start(let state):
            guard let info else { return }
            start(info: info, state: state)
        case .update(let state):
            guard let activity else { return }
            lastState = state
            lastSentAt = Date()
            if state.notUpdated { diagnostics.noteFollow("connection card: Not updated sent by the app") }
            Task { await activity.update(ActivityContent(state: state, staleDate: state.staleDate)) }
        case .end:
            endNow("the pair was closed or changed")
        case .endLeft(let state):
            finishLeft(state)
        }
    }

    private func start(info: ConnectionInfo, state: ConnectionActivityState) {
        // One card at a time: a followed vehicle's goes, and so does anything left from before.
        if vehicleCardUp() {
            endVehicleCard()
            say("the card of the vehicle you followed was ended for it")
        }
        for stray in Activity<ConnectionActivityAttributes>.activities {
            Task { await stray.end(nil, dismissalPolicy: .immediate) }
        }
        if let handed { self.handed = nil; Task { await handed.activity.end(nil, dismissalPolicy: .immediate) } }
        do {
            let made = try Activity.request(attributes: ConnectionActivityAttributes(info: info),
                                            content: ActivityContent(state: state, staleDate: state.staleDate), pushType: nil)
            track(made)
            lastState = state
            lastSentAt = Date()
            memory.handoffKey = nil
            memory.handoffRemoval = nil
            dismissedWhy = nil
            say("started")
        } catch {
            plan.startFailed()
            failure = "Could not start the Live Activity: \(error.localizedDescription)"
            let why = "could not start: \(error.localizedDescription)"
            dismissedWhy = why
            saidNot = why
            say("not started: \(why)")
        }
    }

    private func track(_ value: Activity<ConnectionActivityAttributes>) {
        activity = value
        watcher?.cancel()
        let id = value.id
        watcher = Task { [weak self] in
            for await state in value.activityStateUpdates {
                guard let self else { return }
                if state == .ended || state == .dismissed { self.cardGone(id); return }
            }
        }
    }

    // The card ended and the app did not end it (the app clears `activity` first when it does): the rider swiped it away.
    private func cardGone(_ id: String) {
        guard activity?.id == id else { return }
        activity = nil
        plan.swiped()
        dismissedWhy = "you swiped it away"
        say("gone: you swiped it away")
        persist()
        saidNot = plan.whyNot(key: lastInfo?.key, state: answerable, enabled: enabled, dismissedWhy: dismissedWhy)
        background?.sync(foreground: foreground)
        updateNote()
    }

    // The rider closed or changed the connection, or a vehicle took its place: gone at once.
    private func endNow(_ why: String) {
        guard let activity else { return }
        say("gone: \(why)")
        self.activity = nil
        watcher?.cancel()
        lastState = nil
        Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    // The other bus has left: one last update ("The 20 has left"), which iOS removes about two minutes later.
    func finishLeft(_ state: ConnectionActivityState) {
        guard let activity else { return }
        self.activity = nil
        watcher?.cancel()
        lastState = nil
        plan.finishedLeft()
        say("gone: the other bus has left (iOS removes it in two minutes)")
        end(activity, content: ActivityContent(state: state, staleDate: nil),
            policy: .after(Date().addingTimeInterval(ConnectionCardPlan.removalDelay)))
        persist()
        saidNot = plan.whyNot(key: lastInfo?.key, state: answerable, enabled: enabled, dismissedWhy: dismissedWhy)
        background?.sync(foreground: foreground)
        updateNote()
    }

    // A fresh answer found while the phone is locked.
    func pushFromBackground(pair next: ConnectionPair, state: ConnectionActivityState) {
        pair = next
        for action in plan.heard(state, at: Date()) { perform(action, info: lastInfo) }
    }

    // Nothing true to say while the phone is locked (no answer, an old one, the request failed or is still out): once the last
    // answer is more than two minutes old the card is sent again saying "Not updated". iOS is meant to do that itself when the
    // stale date comes, but it does not always draw the card again then, so the app does not rely on it.
    func quietFromBackground(now: Date = Date()) {
        for action in plan.silent(at: now) { perform(action, info: lastInfo) }
    }

    // The app can no longer update the card (nothing keeps it running, location went off, the two hours are up): it ends the
    // card with "Not updated" and the last known times for iOS to remove, and does not leave the last answer. The pair is
    // still followed; opening the app again puts a new card up.
    func handOff(now: Date = Date()) {
        guard let activity, let key = lastInfo?.key else { return }
        let state = lastState ?? activity.content.state
        let last = ConnectionActivityPolicy.handedOff(state)
        self.activity = nil
        watcher?.cancel()
        lastState = nil
        plan.handedOff()
        switch ConnectionActivityPolicy.removal(for: state, now: now) {
        case .immediately:
            end(activity, content: ActivityContent(state: last, staleDate: nil), policy: .immediate)
            memory.handoffKey = nil
            memory.handoffRemoval = nil
        case .at(let removal):
            handed = (activity, key, removal)
            memory.handoffKey = key
            memory.handoffRemoval = removal
            end(activity, content: ActivityContent(state: last, staleDate: nil), policy: .after(removal))
        }
        persist()
    }

    // Back in the app after a card was handed off: if the rider swiped it away meanwhile, it is not put up again.
    private func resumeCheck() {
        guard let held = handed, foreground else { return }
        handed = nil
        if held.activity.activityState == .dismissed, Date() < held.removal.addingTimeInterval(-30) {
            plan.dismissed = held.key
            dismissedWhy = "you swiped it away while the app was in the background"
            say("gone: \(dismissedWhy ?? "swiped away")")
        }
    }

    // MARK: A card left from an earlier run

    private func adoptIfNeeded(key: String?) {
        guard !adopted else { return }
        adopted = true
        let all = Activity<ConnectionActivityAttributes>.activities
        let found = all.map {
            ConnectionFound(id: $0.id, key: $0.attributes.info.key, live: $0.activityState == .active || $0.activityState == .stale)
        }
        let byHand = handCardUp()
        let decision = ConnectionActivityPolicy.adopt(key: key, found: found, vehicleCardUp: byHand, memory: memory, now: Date())
        if decision.dismiss, let key {
            plan.dismissed = key
            dismissedWhy = byHand ? "a vehicle you follow by hand has your Lock Screen" : "you swiped it away while the app was closed"
        }
        if !decision.end.isEmpty { say("\(decision.end.count) card(s) left from an earlier run were ended") }
        for card in all {
            if card.id == decision.keep, let key {
                track(card)
                lastState = card.content.state
                lastSentAt = nil
                plan.adopted(key: key, state: card.content.state)
                say("kept from an earlier run")
            } else if decision.end.contains(card.id) {
                Task { await card.end(nil, dismissalPolicy: .immediate) }
            }
        }
        persist()
    }

    // MARK: Small things

    private func persist() {
        memory.dismissed = plan.dismissed
        memory.finished = plan.finished
        memory.save(to: defaults)
    }

    // The line under the card when something stops it from working: Live Activities off, or no location for the Lock Screen.
    private func updateNote() {
        var words: String?
        if pair != nil {
            if !enabled {
                words = "Live Activities are turned off for this app. You can turn them on in Settings."
            } else if plan.up != nil, !allowed() {
                words = "Location is off for this app, so the Lock Screen card stops updating when the phone is locked. Allow it in Settings to keep it coming."
            } else {
                words = failure
            }
        }
        if words != lastNote {
            lastNote = words
            note?(words)
        }
        // No card and one could be: "Not on your Lock Screen." and the button. Not while the app is in the background or has just
        // come back (the next look puts the card up again by itself).
        let offering = foreground && !awaitingSync && pair != nil
            && plan.offers(key: lastInfo?.key, state: answerable, enabled: enabled)
        if offering != lastOffer {
            lastOffer = offering
            offer?(offering)
        }
    }

    // One line in the Diagnostics for each reason the card is not up, once.
    private func noteWhyNot() {
        let why = plan.whyNot(key: lastInfo?.key, state: answerable, enabled: enabled, dismissedWhy: dismissedWhy)
        guard why != saidNot else { return }
        saidNot = why
        if let why { say("not started: \(why)") }
    }

    private func say(_ text: String) {
        diagnostics.noteFollow("connection card: \(text)")
    }

    // Ends the card; while the app is still running in the background the end gets the time it needs.
    private func end(_ activity: Activity<ConnectionActivityAttributes>, content: ActivityContent<ConnectionActivityState>?,
                     policy: ActivityUIDismissalPolicy) {
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask(withName: "End Live Activity") { UIApplication.shared.endBackgroundTask(task) }
        let held = task
        Task {
            await activity.end(content, dismissalPolicy: policy)
            UIApplication.shared.endBackgroundTask(held)
        }
    }
}
