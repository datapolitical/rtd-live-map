import Foundation
import UserNotifications

// The "time to leave" alert: one local notification, set for a time, with one fixed identifier so a new plan replaces it.
// Nothing is pushed from a server. It asks for no new kind of permission: the same notification permission the trip alerts use.
struct MeetingNotifier: MeetingAlerting {
    static let identifier = "rtd.calendar-trip"
    static let kind = "calendar-trip"

    func schedule(at date: Date, text: MeetingAlertText, eventKey: String) async {
        guard await AlertNotifier.allowed else { return }
        let content = UNMutableNotificationContent()
        content.title = text.title
        content.body = text.body
        content.sound = .default
        content.interruptionLevel = .active
        content.threadIdentifier = "rtd-calendar-trip"
        content.userInfo = ["kind": Self.kind]
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, date.timeIntervalSinceNow), repeats: false)
        try? await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: Self.identifier, content: content, trigger: trigger))
    }

    func cancel() async {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [Self.identifier])
        center.removeDeliveredNotifications(withIdentifiers: [Self.identifier])
    }
}

// A tap on the alert. The app's notification delegate calls `tapped()`; the map screen claims it once it is up. A tap that
// starts the app finds the map screen not ready yet, so it waits here.
@MainActor
final class MeetingTapRouter {
    static let shared = MeetingTapRouter()
    private var handler: (() -> Void)?
    private var waiting = false

    func tapped() {
        if let handler { handler() } else { waiting = true }
    }

    func claim(_ handler: @escaping () -> Void) {
        self.handler = handler
        if waiting {
            waiting = false
            handler()
        }
    }
}

extension RidesAppDelegate {
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completionHandler: @escaping () -> Void) {
        let mine = (response.notification.request.content.userInfo["kind"] as? String) == MeetingNotifier.kind
        completionHandler()
        if mine { Task { @MainActor in MeetingTapRouter.shared.tapped() } }
    }
}
