import Foundation
import CoreLocation
import UIKit
import UserNotifications

// What background wake-ups need, kept in a small file of its own. iOS cannot read a "complete protection" file
// while the phone is locked, and a wake-up often happens with the phone locked, so this one file uses "complete
// until first unlock". It exists only while the rider has notifications, automatic Live Activities or background
// checks turned on, holds copies of the learned trips (never the rides), and is deleted when they are off.
enum AlertPlanFile {
    static var url: URL { RideDisk.folder.appending(path: "alert-plan.json") }

    static func load() -> AlertPlan? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(AlertPlan.self, from: data)
    }

    static func save(_ plan: AlertPlan) {
        do {
            let folder = RideDisk.folder
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                    attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
            var mark = URLResourceValues()
            mark.isExcludedFromBackup = true
            var directory = folder
            try? directory.setResourceValues(mark)
            try JSONEncoder().encode(plan).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch {
            // Without the plan, background checks simply do nothing.
        }
    }

    static func erase() { try? FileManager.default.removeItem(at: url) }
}

// Region monitoring around the stops the rider usually boards at, plus significant location changes. Both are
// the low-power kinds iOS offers; neither needs a background mode. They exist only when the rider allowed
// "Always" location and turned on background checks. A wake-up checks the usual trips once, and may send a
// local notification. It never starts a Live Activity (iOS only allows that from the open app).
@MainActor
final class BackgroundWatcher: NSObject, CLLocationManagerDelegate {
    static let shared = BackgroundWatcher()

    private let manager = CLLocationManager()
    private var lastCheck = Date.distantPast
    private var working = false

    // Called when the app starts, including when iOS starts it only to deliver a location event.
    func resume() {
        manager.delegate = self
        configure()
    }

    // Called at launch and whenever the plan file or the permission changes.
    func configure() {
        manager.delegate = self
        guard let plan = AlertPlanFile.load(), plan.settings.backgroundChecks, plan.settings.notifications,
              manager.authorizationStatus == .authorizedAlways,
              CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self) else {
            stopAll()
            return
        }
        manager.startMonitoringSignificantLocationChanges()
        var wanted = [CLCircularRegion]()
        var seen = Set<String>()
        for trip in plan.trips.sorted(by: { $0.score > $1.score }) where trip.days >= TripCheck.minimumDays {
            guard let point = trip.stopPoint, seen.insert(trip.stopKey).inserted, wanted.count < 20 else { continue }
            let region = CLCircularRegion(center: CLLocationCoordinate2D(latitude: point.latitude, longitude: point.longitude),
                                          radius: 250, identifier: trip.stopKey)
            region.notifyOnEntry = true
            region.notifyOnExit = false
            wanted.append(region)
        }
        for region in manager.monitoredRegions where !wanted.contains(where: { $0.identifier == region.identifier }) {
            manager.stopMonitoring(for: region)
        }
        for region in wanted where !manager.monitoredRegions.contains(where: { $0.identifier == region.identifier }) {
            manager.startMonitoring(for: region)
        }
    }

    private func stopAll() {
        manager.stopMonitoringSignificantLocationChanges()
        for region in manager.monitoredRegions { manager.stopMonitoring(for: region) }
    }

    func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) {
        MeetingBackground.locationWake()
        check()
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MeetingBackground.locationWake()
        check()
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) { configure() }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}

    private func check() {
        guard !working, Date().timeIntervalSince(lastCheck) > 300,
              let plan = AlertPlanFile.load(), plan.settings.backgroundChecks, plan.settings.notifications else { return }
        working = true
        lastCheck = Date()
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask(withName: "Check usual trips") {
            UIApplication.shared.endBackgroundTask(task)
        }
        let started = task
        Task { [weak self] in
            let result = await TripCheck.run(plan, now: Date()) { trip in
                await CardFeedClient.observe(stopKey: trip.stopKey, stopIds: [trip.stopId].compactMap { $0 })
            }
            for message in result.outcome.messages { await AlertNotifier.send(message) }
            AlertPlanFile.save(result.plan)
            self?.working = false
            UIApplication.shared.endBackgroundTask(started)
        }
    }
}

// Present notifications while the app is open, too, and start the background watcher at launch.
@MainActor
final class RidesAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        BackgroundWatcher.shared.resume()
        MeetingBackground.register()
        return true
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }
}
