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

// The Live Activity the rider started, if any. One at a time. The app updates it while it can run; when it
// cannot, the activity's own stale date makes the Lock Screen say the data is old. Updates arrive only from the
// app here; a later push path could call `push(_:)` the same way.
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
    }

    @Published private(set) var followed: Followed?
    @Published private(set) var message: String?

    private var activity: Activity<RideActivityAttributes>?
    private var lastState: RideActivityState?
    private var watcher: Task<Void, Never>?
    private var missingSince: TimeInterval?
    // Trips whose activity ended (by the rider, the system or arrival): never started again automatically today.
    private(set) var endedTripIds = Set<String>()

    var enabled: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

    init() { adopt() }

    // An activity left over from an earlier run of the app: keep following it, and end any extras.
    private func adopt() {
        let running = Activity<RideActivityAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
        guard let first = running.first else { return }
        track(first)
        for extra in running.dropFirst() { Task { await extra.end(nil, dismissalPolicy: .immediate) } }
    }

    private func track(_ value: Activity<RideActivityAttributes>) {
        activity = value
        let a = value.attributes
        followed = Followed(kind: a.kind, vehicleId: a.vehicleId, tripId: a.tripId, stopSequence: a.stopSequence,
                            place: a.place, routeLabel: a.routeLabel, destination: a.destination)
        lastState = nil
        missingSince = nil
        watcher?.cancel()
        let id = value.id
        watcher = Task { [weak self] in
            for await state in value.activityStateUpdates {
                if state == .ended || state == .dismissed {
                    self?.finish(id)
                    return
                }
            }
        }
    }

    private func finish(_ id: String) {
        guard activity?.id == id else { return }
        if let followed { endedTripIds.insert(followed.tripId) }
        activity = nil
        followed = nil
        lastState = nil
    }

    func clearMessage() { message = nil }

    // MARK: Starting

    static func attributes(vehicle: Vehicle, route: Route, rows: [Arrival]?, stopSequence: Int?) -> RideActivityAttributes {
        let paint = Paint(route.colorKey)
        let stop = stopSequence.flatMap { id in rows?.first { $0.id == id }?.stop }
        let destination = vehicle.destination.isEmpty ? (route.name.isEmpty ? "Route \(route.label)" : route.name) : vehicle.destination
        return RideActivityAttributes(kind: stopSequence == nil ? .vehicle : .departure, routeLabel: route.label,
                                      fillHex: paint.fill.rideHex, inkHex: paint.ink.rideHex, isRail: route.isRail,
                                      destination: destination, stopName: stop ?? "Next stop", vehicleId: vehicle.id,
                                      tripId: vehicle.trip, stopSequence: stopSequence, scheduledStart: false, place: nil)
    }

    // Starts (or replaces) the activity. Returns words for the rider when it could not start.
    @discardableResult
    func start(_ attributes: RideActivityAttributes, state: RideActivityState) -> String? {
        guard enabled else {
            message = "Live Activities are turned off for this app. You can turn them on in Settings."
            return message
        }
        endNow()
        do {
            let content = ActivityContent(state: state, staleDate: state.staleDate)
            let made = try Activity.request(attributes: attributes, content: content, pushType: nil)
            track(made)
            lastState = state
            message = nil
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
            _ = try Activity.request(attributes: attributes, content: ActivityContent(state: state, staleDate: nil),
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
        guard let activity, state != lastState else { return }
        lastState = state
        Task { await activity.update(ActivityContent(state: state, staleDate: state.staleDate)) }
    }

    // Called with what the app currently knows about the followed vehicle.
    func refresh(vehicle: Vehicle?, rows: [Arrival]?, tripReceived: Date?, fleetKnown: Bool, now: Date = Date()) {
        guard let followed, activity != nil else { return }
        let time = now.timeIntervalSince1970
        if vehicle == nil { missingSince = missingSince ?? time } else { missingSince = nil }
        let received = tripReceived?.timeIntervalSince1970
        if let end = RideActivityFeed.finished(vehicle: vehicle, fleetKnown: fleetKnown, missingSince: missingSince,
                                               rows: rows, stopSequence: followed.stopSequence, now: time) {
            switch end {
            case .arrived: stop(after: 120)
            case .vehicleGone: stop(after: 0)
            }
            return
        }
        push(RideActivityFeed.state(vehicle: vehicle, rows: rows, stopSequence: followed.stopSequence,
                                    tripReceived: received, now: time))
    }

    func stop(after seconds: TimeInterval = 0) {
        guard let activity else { return }
        if let followed { endedTripIds.insert(followed.tripId) }
        self.activity = nil
        followed = nil
        lastState = nil
        watcher?.cancel()
        Task {
            await activity.end(nil, dismissalPolicy: seconds > 0 ? .after(Date().addingTimeInterval(seconds)) : .immediate)
        }
    }

    private func endNow() {
        guard let activity else { return }
        self.activity = nil
        followed = nil
        watcher?.cancel()
        Task { await activity.end(nil, dismissalPolicy: .immediate) }
    }

    // Activities scheduled for later (iOS 26) or running, for the automatic-start check.
    var knownTripIds: Set<String> {
        Set(Activity<RideActivityAttributes>.activities.map { $0.attributes.tripId })
    }
}
