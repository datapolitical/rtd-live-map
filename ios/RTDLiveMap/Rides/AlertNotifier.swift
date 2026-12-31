import Foundation
import UserNotifications

// Local notifications only: nothing is pushed from a server. They are ordinary ("active") notifications:
// the app does not ask for time-sensitive delivery, so Focus and Do Not Disturb keep their say.
enum AlertNotifier {
    static func status() async -> UNAuthorizationStatus {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    // Asks iOS for permission. Only called when the rider turns notifications on.
    static func ask() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])) ?? false
    }

    static var allowed: Bool {
        get async {
            let current = await status()
            return current == .authorized || current == .provisional || current == .ephemeral
        }
    }

    // The message's key is the request identifier, so asking twice for the same situation replaces, never repeats.
    static func send(_ message: AlertMessage) async {
        guard await allowed else { return }
        let content = UNMutableNotificationContent()
        content.title = message.title
        content.body = message.body
        content.sound = .default
        content.interruptionLevel = .active
        content.threadIdentifier = "rtd-trips"
        let request = UNNotificationRequest(identifier: message.key, content: content, trigger: nil)
        try? await UNUserNotificationCenter.current().add(request)
    }

    static func clearDelivered() {
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    }
}
