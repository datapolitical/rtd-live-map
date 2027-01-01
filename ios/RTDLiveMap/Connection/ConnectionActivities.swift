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
    func sync(_ input: ConnectionCardInput)
    func setForeground(_ on: Bool)
    func wentToBackground()
    func vehicleCardStarted()
}

// The Live Activity for the pair being followed. It starts by itself when the pair is picked (no setting, no extra tap),
// stays true while the app can run, and is ended when the rider closes or changes the connection or the other bus has
// left. One card at a time: starting this one ends a followed vehicle's card, and following a vehicle ends this one (the
// pair is still followed in the app). If the rider swipes the card away it is not started again for that pair. What the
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
        adoptIfNeeded(key: input.info?.key)
        resumeCheck()
        pair = input.pair
        lastInfo = input.info
        let state = ConnectionActivityPolicy.state(now: input.now, pair: input.pair, answeredAt: input.answeredAt,
                                                   cardUp: plan.up != nil, at: Date())
        // Live Activities off: following still works, and one short line says so.
        let startable = enabled || plan.up != nil
        let actions = plan.step(key: input.info?.key, state: startable ? state : nil)
        for action in actions { perform(action, info: input.info) }
        if input.info == nil {
            failure = nil
            memory = ConnectionCardMemory()
            memory.save(to: defaults)
        } else {
            persist()
        }
        background?.sync(foreground: foreground)
        updateNote()
    }

    func setForeground(_ on: Bool) {
        foreground = on
        background?.sync(foreground: on)
    }

    // The app is in the background: with nothing keeping it running, nothing will update the card.
    func wentToBackground() {
        guard plan.up != nil, !(background?.isRunning ?? false) else { return }
        handOff()
    }

    // The rider followed a vehicle: its card replaces this one. The pair goes on in the app; this card is not started again.
    func vehicleCardStarted() {
        guard plan.up != nil else { return }
        plan.swiped()
        endNow()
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
            endNow()
        case .endLeft(let state):
            finishLeft(state)
        }
    }

    private func start(info: ConnectionInfo, state: ConnectionActivityState) {
        // One card at a time: a followed vehicle's goes, and so does anything left from before.
        if vehicleCardUp() { endVehicleCard() }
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
        } catch {
            plan.startFailed()
            failure = "Could not start the Live Activity: \(error.localizedDescription)"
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
        persist()
        background?.sync(foreground: foreground)
    }

    // The rider closed or changed the connection: gone at once, nothing more said.
    private func endNow() {
        guard let activity else { return }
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
        end(activity, content: ActivityContent(state: state, staleDate: nil),
            policy: .after(Date().addingTimeInterval(ConnectionCardPlan.removalDelay)))
        persist()
        background?.sync(foreground: foreground)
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
        if held.activity.activityState == .dismissed, Date() < held.removal.addingTimeInterval(-30) { plan.dismissed = held.key }
    }

    // MARK: A card left from an earlier run

    private func adoptIfNeeded(key: String?) {
        guard !adopted else { return }
        adopted = true
        let all = Activity<ConnectionActivityAttributes>.activities
        let found = all.map {
            ConnectionFound(id: $0.id, key: $0.attributes.info.key, live: $0.activityState == .active || $0.activityState == .stale)
        }
        let decision = ConnectionActivityPolicy.adopt(key: key, found: found, vehicleCardUp: handCardUp(), memory: memory, now: Date())
        if decision.dismiss, let key { plan.dismissed = key }
        for card in all {
            if card.id == decision.keep, let key {
                track(card)
                lastState = card.content.state
                lastSentAt = nil
                plan.adopted(key: key, state: card.content.state)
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
        guard words != lastNote else { return }
        lastNote = words
        note?(words)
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
