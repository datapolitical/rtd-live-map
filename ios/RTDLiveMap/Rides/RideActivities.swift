import Foundation
import UIKit
import ActivityKit

extension UIColor {
    // "RRGGBB" in the light appearance, which is how the map draws route badges.
    var rideHex: String {
        let light = resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        light.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        return String(format: "%02X%02X%02X", Int((red * 255).rounded()), Int((green * 255).rounded()),
                      Int((blue * 255).rounded()))
    }
}

// Which Live Activity may replace which. A vehicle the rider follows by hand replaces the card of a followed connection
// ("Will I make my connection?"). A card the app starts by itself for a usual trip, or that iOS starts at a set time, has no
// vehicle: it is not started or scheduled while a connection is followed, and when one turns up anyway it does not end the
// connection's card.
enum AutomaticCards {
    static func mayStart(connectionFollowed: Bool) -> Bool { !connectionFollowed }

    static func maySchedule(connectionFollowed: Bool) -> Bool { !connectionFollowed }

    static func isAutomatic(_ followed: RideActivities.Followed) -> Bool { followed.vehicleId.isEmpty }

    static func replacesConnection(followed: RideActivities.Followed?) -> Bool {
        guard let followed else { return false }
        return !isAutomatic(followed)
    }
}

// The Live Activity the rider started, if any. One at a time. The app updates it while it can run. When nothing keeps
// the app running (the phone is locked and background following is off) the app ends the card first, with a removal time
// for iOS to keep (`handOff`), and starts a new one when the rider comes back (`resumeIfHandedOff`). A card nobody can
// update says so by its own stale date, and while the app runs it sends the old card itself (`flagOld`). Updates arrive
// only from the app here; a later push path could call `push(_:)` the same way.
@MainActor
final class RideActivities: ObservableObject {
    struct Followed: Equatable {
        var kind: RideActivityAttributes.Kind
        var vehicleId: String
        var tripId: String
        var stopSequence: Int?
        var place: String?
        var routeLabel: String
        var destination: String
        var locked: Int? = nil      // the stop near the rider, once chosen, so a few metres of GPS drift never swaps it
        var onBus = false           // the rider said "I'm on this bus": no stop near them is guessed
    }

    // Why a followed vehicle stopped being followed. The background updates and the diagnostics screen read it.
    enum EndReason: String {
        case arrived = "the vehicle reached your stop"
        case unfollowed = "you stopped following"
        case dismissed = "the Live Activity was dismissed"
        case tripEnded = "the trip ended"
    }

    @Published private(set) var followed: Followed?
    @Published private(set) var message: String?

    private var activity: Activity<RideActivityAttributes>?
    private var lastState: RideActivityState?
    private var watcher: Task<Void, Never>?
    private var missingSince: TimeInterval?
    // The card the app ended itself, for iOS to remove at `removal`. The rider is still following until then: its end is
    // not a dismissal, and nothing is sent to it.
    private var handoff: (id: String, removal: Date)?
    private var flaggedOld = false
    private var lastSentAt: Date?       // when the card was last given content: the minutes it reads are the minutes of that moment
    // Trips whose activity ended (by the rider, the system or arrival): never started again automatically today.
    private(set) var endedTripIds = Set<String>()
    private(set) var lastEnd: EndReason?
    private(set) var targetRow: Arrival?      // the rider's stop on the followed trip, for the light feed while locked
    var lastSentState: RideActivityState? { lastState }

    var enabled: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

    init() { adopt() }

    // An activity left over from an earlier run of the app: keep following it with the stop the rider had, and end any
    // extras. One whose stop's time is long past is ended at once; one the app ended itself for iOS to remove comes back
    // as a new card when the app is next on screen.
    private func adopt(now: Date = Date()) {
        let memory = FollowMemoryStore.load()
        let all = Activity<RideActivityAttributes>.activities
        let running = all.filter { $0.activityState == .active || $0.activityState == .stale }
        if let first = running.first {
            for extra in running.dropFirst() { Task { await extra.end(nil, dismissalPolicy: .immediate) } }
            let state = first.content.state
            if RideActivityFeed.relaunch(state: state, handedOffUntil: nil, now: now) == .endNow {
                lastEnd = .arrived
                endedTripIds.insert(first.attributes.tripId)
                FollowMemoryStore.clear()
                Task { await first.end(nil, dismissalPolicy: .immediate) }
                return
            }
            track(first)
            lastState = state
            if let memory, memory.activityId == first.id { applyMemory(memory) }
            remember()
            return
        }
        if let memory, let removal = memory.removal, let ended = all.first(where: { $0.id == memory.activityId }),
           ended.activityState == .ended {
            if RideActivityFeed.relaunch(state: ended.content.state, handedOffUntil: removal, now: now) == .resume {
                activity = ended
                followed = Self.makeFollowed(from: ended.attributes)
                applyMemory(memory)
                lastState = ended.content.state
                handoff = (ended.id, removal)
                watch(ended)
                return
            }
            Task { await ended.end(nil, dismissalPolicy: .immediate) }
        }
        FollowMemoryStore.clear()
    }

    private static func makeFollowed(from a: RideActivityAttributes) -> Followed {
        Followed(kind: a.kind, vehicleId: a.vehicleId, tripId: a.tripId, stopSequence: a.stopSequence,
                 place: a.place, routeLabel: a.routeLabel, destination: a.destination)
    }

    private func applyMemory(_ memory: FollowMemory) {
        followed?.stopSequence = memory.stopSequence
        followed?.locked = memory.locked
        followed?.onBus = memory.onBus
    }

    // The rider's stop is kept on the phone while following, so a relaunch keeps it. Erased when following ends.
    private func remember() {
        guard let activity, let followed else { return }
        FollowMemoryStore.save(FollowMemory(activityId: activity.id, stopSequence: followed.stopSequence, locked: followed.locked,
                                            onBus: followed.onBus, removal: handoff?.removal))
    }

    private func track(_ value: Activity<RideActivityAttributes>) {
        activity = value
        followed = Self.makeFollowed(from: value.attributes)
        lastState = nil
        missingSince = nil
        flaggedOld = false
        watch(value)
    }

    private func watch(_ value: Activity<RideActivityAttributes>) {
        watcher?.cancel()
        let id = value.id
        watcher = Task { [weak self] in
            for await state in value.activityStateUpdates {
                guard let self else { return }
                if (state == .ended || state == .dismissed), self.cardEnded(id, state) { return }
            }
        }
    }

    // True when the card's end means following is over.
    private func cardEnded(_ id: String, _ state: ActivityState) -> Bool {
        let handedOff = handoff?.id == id
        guard RideActivityFeed.endsFollowing(state == .dismissed ? .dismissed : .ended, handedOff: handedOff) else { return false }
        if handedOff { finishHandoff(id) } else { finish(id, reason: .dismissed) }
        return true
    }

    private func finishHandoff(_ id: String) {
        guard activity?.id == id else { return }
        let due = handoff.map { Date() >= $0.removal.addingTimeInterval(-30) } ?? true
        finish(id, reason: due ? .arrived : .dismissed)
    }

    private func finish(_ id: String, reason: EndReason) {
        guard activity?.id == id else { return }
        lastEnd = reason
        if let followed { endedTripIds.insert(followed.tripId) }
        activity = nil
        followed = nil
        lastState = nil
        handoff = nil
        FollowMemoryStore.clear()
    }

    func clearMessage() { message = nil }

    // MARK: Starting

    static func attributes(vehicle: Vehicle, route: Route, rows: [Arrival]?, stopSequence: Int?) -> RideActivityAttributes {
        let paint = Paint(route.colorKey)
        let destination = vehicle.destination.isEmpty ? (route.name.isEmpty ? "Route \(route.label)" : route.name) : vehicle.destination
        return RideActivityAttributes(kind: stopSequence == nil ? .vehicle : .departure, routeLabel: route.label,
                                      fillHex: paint.fill.rideHex, inkHex: paint.ink.rideHex, isRail: route.isRail,
                                      destination: destination, stopName: "", vehicleId: vehicle.id,
                                      tripId: vehicle.trip, stopSequence: stopSequence, scheduledStart: false, place: nil)
    }

    // Starts (or replaces) the activity. Returns words for the rider when it could not start.
    @discardableResult
    func start(_ attributes: RideActivityAttributes, state: RideActivityState, locked: Int? = nil, onBus: Bool = false) -> String? {
        guard enabled else {
            message = "Live Activities are turned off for this app. You can turn them on in Settings."
            return message
        }
        endNow()
        do {
            let content = ActivityContent(state: state, staleDate: state.staleDate)
            let made = try Activity.request(attributes: attributes, content: content, pushType: nil)
            track(made)
            followed?.locked = locked
            followed?.onBus = onBus
            lastEnd = nil
            lastState = state
            lastSentAt = Date()
            message = nil
            remember()
            return nil
        } catch {
            message = "Could not start the Live Activity: \(error.localizedDescription)"
            return message
        }
    }

    #if compiler(>=6.2)
    // iOS 26 and later can start an activity at a set time, from the app while it is open. It shows the
    // timetable until the app runs again, and says so.
    @available(iOS 26.0, *)
    @discardableResult
    func schedule(_ attributes: RideActivityAttributes, state: RideActivityState, at start: Date,
                  title: String, body: String) -> Bool {
        guard enabled else { return false }
        let alert = AlertConfiguration(title: LocalizedStringResource(String.LocalizationValue(title)),
                                       body: LocalizedStringResource(String.LocalizationValue(body)), sound: .default)
        do {
            _ = try Activity.request(attributes: attributes, content: ActivityContent(state: state, staleDate: state.staleDate),
                                     pushType: nil, style: .standard, alertConfiguration: alert, start: start)
            return true
        } catch {
            return false
        }
    }
    #endif

    // MARK: Updating and ending

    // Sends a new state when it differs from the last one. Both the vehicle path and any later push path use it.
    func push(_ state: RideActivityState) {
        guard let activity, handoff == nil, state != lastState else { return }
        lastState = state
        lastSentAt = Date()
        flaggedOld = false
        Task { await activity.update(ActivityContent(state: state, staleDate: state.staleDate)) }
    }

    // The big minutes are plain text, drawn when the card is drawn, and nothing counts them down. So while the app can run,
    // the same answer is sent again as soon as the minute the card reads has changed, even when RTD has sent nothing new
    // (push above ignores an answer that has not changed). Between two sends the card reads at most one minute too high,
    // never too low. Not for a card that already looks old (it shows a clock time) or one the app has handed to iOS.
    func refreshMinutes(now: Date = Date()) {
        guard let activity, handoff == nil, !flaggedOld, let state = lastState, !RideActivityFeed.looksOld(state, now: now),
              FollowPolicy.minuteChanged(state, since: lastSentAt ?? .distantPast, now: now) else { return }
        lastSentAt = now
        Task { await activity.update(ActivityContent(state: state, staleDate: state.staleDate)) }
    }

    // The light feed gave nothing new and the card's last report is already old. Its stale date (two minutes after the report)
    // has gone by, and iOS does not always draw a card again by itself when that happens, so the app sends the card again,
    // marked old: it is drawn again then and says "Last known" instead of minutes that are no longer true.
    func flagOld(now: Date = Date()) {
        guard let activity, handoff == nil, let state = lastState, !flaggedOld,
              RideActivityFeed.looksOld(state, now: now) else { return }
        flaggedOld = true
        Task { await activity.update(ActivityContent(state: state, staleDate: now)) }
    }

    // Called with what the app currently knows about the followed vehicle.
    func refresh(vehicle: Vehicle?, rows: [Arrival]?, tripReceived: Date?, fleetKnown: Bool, rider: GeoPoint?,
                 now: Date = Date()) {
        guard let followed, activity != nil, handoff == nil else { return }
        let time = now.timeIntervalSince1970
        if vehicle == nil { missingSince = missingSince ?? time } else { missingSince = nil }
        let received = tripReceived?.timeIntervalSince1970
        let state = RideActivityFeed.state(vehicle: vehicle, rows: rows, picked: followed.stopSequence, locked: followed.locked,
                                           rider: rider, onBus: followed.onBus, tripReceived: received, now: time)
        // The stop near the rider, once chosen, stays for the trip.
        var target: Int?
        if let rows, let choice = RiderStop.choose(rows: rows, picked: followed.stopSequence, locked: followed.locked,
                                                   rider: rider, onBus: followed.onBus, now: time) {
            targetRow = choice.row
            if choice.role == .nearYou, followed.locked == nil {
                self.followed?.locked = choice.row.id
                remember()
            }
            if choice.role != .next { target = choice.row.id }
        }
        if let end = RideActivityFeed.finished(vehicle: vehicle, fleetKnown: fleetKnown, missingSince: missingSince,
                                               rows: rows, target: target, now: time) {
            switch end {
            case .arrived:
                let at = rows?.first { $0.id == target }?.time.map { Date(timeIntervalSince1970: $0) }
                stop(reason: .arrived, final: RideActivityFeed.arrived(lastState ?? state, at: at, now: now), after: 120)
            case .vehicleGone:
                stop(reason: .tripEnded)
            }
            return
        }
        push(state)
    }

    // The rider picked another stop on the vehicle's card after following started: it replaces the target.
    func retarget(stop sequence: Int?) {
        guard followed != nil, followed?.stopSequence != sequence else { return }
        followed?.stopSequence = sequence
        followed?.locked = nil
        remember()
    }

    // "I'm on this bus": no stop near the rider is guessed any more; the vehicle's next stop is used until they pick one.
    func setOnBus(_ vehicleId: String) {
        guard followed?.vehicleId == vehicleId, followed?.onBus == false else { return }
        followed?.onBus = true
        if followed?.stopSequence == nil { followed?.locked = nil }
        remember()
    }

    func stop(reason: EndReason = .unfollowed, final: RideActivityState? = nil, after seconds: TimeInterval = 0) {
        guard let activity else { return }
        lastEnd = reason
        if let followed { endedTripIds.insert(followed.tripId) }
        self.activity = nil
        followed = nil
        lastState = nil
        handoff = nil
        FollowMemoryStore.clear()
        watcher?.cancel()
        let policy: ActivityUIDismissalPolicy = seconds > 0 ? .after(Date().addingTimeInterval(seconds)) : .immediate
        end(activity, content: final.map { ActivityContent(state: $0, staleDate: nil) }, policy: policy)
    }

    private func endNow() {
        guard let activity else { return }
        self.activity = nil
        followed = nil
        handoff = nil
        FollowMemoryStore.clear()
        watcher?.cancel()
        Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    // The app can no longer run (it went to the background with nothing keeping it going, or background following hit
    // its limit or lost its permission): end the card with its current state and the time iOS is to remove it, two
    // minutes after the stop's time (at most four hours on, which iOS allows). A card whose time has already passed is
    // removed at once. The rider is still following: coming back replaces this card with a new one. Stops away is
    // dropped, as the light feed does, since nothing will keep that number true.
    func handOff(now: Date = Date()) {
        guard let activity, handoff == nil, followed != nil else { return }
        var state = activity.content.state
        state.stopsAway = nil
        state.handedOff = true      // the card then shows when the vehicle is expected, as a clock time: no minutes to go stale
        switch RideActivityFeed.ending(for: state, now: now) {
        case .immediately:
            stop(reason: .arrived)
        case .at(let removal):
            handoff = (activity.id, removal)
            remember()
            end(activity, content: ActivityContent(state: state, staleDate: state.staleDate), policy: .after(removal))
        }
    }

    // The app is on screen again. A card it ended for iOS to remove is replaced by a new one for the same trip and the
    // same stop while its removal time is ahead (the rider did not stop following), and the ended one is taken off at once
    // so there are never two. If the rider swiped it away or iOS removed it meanwhile, following is over.
    func resumeIfHandedOff(now: Date = Date()) {
        guard let old = activity, let handoff, old.id == handoff.id, let kept = followed else { return }
        var state = old.content.state
        state.handedOff = false
        guard old.activityState == .ended,
              RideActivityFeed.relaunch(state: state, handedOffUntil: handoff.removal, now: now) == .resume else {
            if old.activityState != .dismissed { Task { await old.end(nil, dismissalPolicy: .immediate) } }
            finishHandoff(old.id)
            return
        }
        guard enabled else { finishHandoff(old.id); return }
        do {
            let stale = state.staleDate(after: now)
            let made = try Activity.request(attributes: old.attributes, content: ActivityContent(state: state, staleDate: stale),
                                            pushType: nil)
            self.handoff = nil
            track(made)
            followed = kept
            lastState = state
            lastSentAt = now
            remember()
            Task { await old.end(nil, dismissalPolicy: .immediate) }
        } catch {
            message = "Could not start the Live Activity: \(error.localizedDescription)"
            finishHandoff(old.id)
        }
    }

    // Ends the card; while the app is still running in the background the end gets the time it needs.
    private func end(_ activity: Activity<RideActivityAttributes>, content: ActivityContent<RideActivityState>?,
                     policy: ActivityUIDismissalPolicy) {
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask(withName: "End Live Activity") { UIApplication.shared.endBackgroundTask(task) }
        let held = task
        Task {
            await activity.end(content, dismissalPolicy: policy)
            UIApplication.shared.endBackgroundTask(held)
        }
    }

    // Activities scheduled for later (iOS 26) or running, for the automatic-start check.
    var knownTripIds: Set<String> {
        Set(Activity<RideActivityAttributes>.activities.map { $0.attributes.tripId })
    }
}
