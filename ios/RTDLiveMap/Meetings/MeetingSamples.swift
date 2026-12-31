#if DEBUG
import SwiftUI
import UIKit

// Made-up calendar trips for the screenshots and the closed-launch check: a "Museum visit" at the Denver Museum of Nature &
// Science, a pretend calendar, search, planner, position and notifications. Nothing here reads a real calendar, asks for a
// permission or touches the network.
//
//   -SampleFleet -SampleMeeting live|scheduled|late|detail     the map with the banner (detail also opens the trip detail)
//   -SampleMeetingScreen settings|refused                      the Calendar trips screen on its own
//   -MeetingClosedLaunch [-MeetingExpire]                      the background refresh, run straight from launch
enum MeetingSamples {
    static var scenario: String? { UserDefaults.standard.string(forKey: "SampleMeeting") }
    static var screen: String? { UserDefaults.standard.string(forKey: "SampleMeetingScreen") }
    static var active: Bool { scenario != nil || MeetingClosedLaunch.requested }

    // The pretend event starts on a quarter hour about 75 minutes from now, so the times on screen are round.
    static let start: Date = {
        let target = Date().addingTimeInterval(75 * 60).timeIntervalSince1970
        return Date(timeIntervalSince1970: (target / 900).rounded(.up) * 900)
    }()

    static let museum = MeetingPoint(lat: 39.7476, lon: -104.9428)
    static let boarding = MeetingStopPoint(name: "E Colfax Ave & Logan St", lat: 39.7405, lon: -104.9969, stop: "10101")
    static let alerts = SampleAlerts()

    static func events() -> [MeetingEvent] {
        var lunch = MeetingEvent(id: "sample-lunch", title: "Lunch", start: start.addingTimeInterval(-30 * 60), end: start.addingTimeInterval(-5 * 60),
                                 calendarId: "work", locationText: "The usual place", point: nil)
        lunch.onlineOnly = false
        let visit = MeetingEvent(id: "sample-museum", title: "Museum visit", start: start, end: start.addingTimeInterval(3600), calendarId: "work",
                                 locationText: "Denver Museum of Nature & Science", point: museum)
        return [lunch, visit]
    }

    static func engine(scenario named: String? = nil, access: MeetingAccess = .granted, alerts recorder: SampleAlerts? = nil) -> MeetingEngine? {
        let name = named ?? scenario ?? (MeetingClosedLaunch.requested ? "live" : nil)
        guard let name else { return nil }
        var settings = MeetingSettings()
        settings.enabled = true
        return MeetingEngine(calendar: SampleCalendar(state: access, items: events()), finder: SampleFinder(), planner: SamplePlanner(scenario: name),
                             locator: SampleLocator(), alerts: recorder ?? alerts, store: MemoryMeetingStore(settings: settings))
    }
}

final class SampleCalendar: MeetingCalendarSource {
    var state: MeetingAccess
    let items: [MeetingEvent]
    init(state: MeetingAccess, items: [MeetingEvent]) { self.state = state; self.items = items }
    func access() -> MeetingAccess { state }
    func requestAccess() async -> Bool { state == .granted }
    func calendars() -> [MeetingCalendarInfo] {
        [MeetingCalendarInfo(id: "work", title: "Work", colorHex: ""), MeetingCalendarInfo(id: "home", title: "Home", colorHex: "")]
    }
    func events(from: Date, to: Date) -> [MeetingEvent] { state == .granted ? items.filter { $0.start >= from && $0.start <= to } : [] }
}

struct SampleFinder: MeetingPlaceFinding {
    // "The usual place" is not a place anyone can find: it is listed as one the app couldn't find.
    func find(_ text: String) async -> [MeetingFoundPlace] { [] }
}

struct SampleLocator: MeetingLocating {
    func current(maxAge: TimeInterval) async -> MeetingPoint? { MeetingPoint(lat: 39.7385, lon: -104.9905) }
}

final class SampleAlerts: MeetingAlerting {
    private let lock = NSLock()
    private var count = 0
    private var cancelled = 0
    var scheduledCount: Int { lock.meetingLocked { count } }
    var cancelCount: Int { lock.meetingLocked { cancelled } }
    func schedule(at: Date, text: MeetingAlertText, eventKey: String) async { lock.meetingLocked { count += 1 } }
    func cancel() async { lock.meetingLocked { cancelled += 1 } }
}

struct SamplePlanner: MeetingPlanning {
    let scenario: String

    func plan(_ request: MeetingPlanRequest) async -> Result<MeetingPlanAnswer, MeetingPlanFailure> {
        let live = scenario != "scheduled"
        func date(_ seconds: Double) -> Date { Date(timeIntervalSince1970: seconds) }
        func trip(leaves: Double, arrives: Double) -> MeetingTrip {
            let boards = leaves + 240
            let walkIn = MeetingLeg(mode: "WALK", start: leaves, end: boards, live: false, meters: 320,
                                    from: MeetingStopPoint(name: "Start", lat: 39.7385, lon: -104.9905), to: MeetingSamples.boarding)
            let ride = MeetingLeg(mode: "BUS", start: boards, end: arrives - 180, live: live, meters: 5200, route: "15", trip: SampleFleet.trip("6142"),
                                  serviceDate: nil, from: MeetingSamples.boarding,
                                  to: MeetingStopPoint(name: "E 17th Ave & Colorado Blvd", lat: 39.7436, lon: -104.9363, stop: "10151"))
            let walkOut = MeetingLeg(mode: "WALK", start: arrives - 180, end: arrives, live: false, meters: 240, from: ride.to,
                                     to: MeetingStopPoint(name: "Destination", lat: 39.7476, lon: -104.9428))
            return MeetingTrip(start: leaves, end: arrives, legs: [walkIn, ride, walkOut])
        }
        let now = Date().timeIntervalSince1970
        if request.arriveBy {
            if scenario == "late" { return .success(MeetingPlanAnswer(trips: [])) }
            let deadline = Double(request.time)
            return .success(MeetingPlanAnswer(at: now, trips: [
                trip(leaves: deadline - 70 * 60, arrives: deadline - 40 * 60),
                trip(leaves: deadline - 40 * 60, arrives: deadline - 2 * 60),
                trip(leaves: deadline - 30 * 60, arrives: deadline + 4 * 60)
            ]))
        }
        return .success(MeetingPlanAnswer(at: now, trips: [trip(leaves: now + 5 * 60, arrives: MeetingSamples.start.timeIntervalSince1970 + 12 * 60)]))
    }
}

// The settings screens on their own, over no map.
struct MeetingGallery: View {
    static var requested: String? { MeetingSamples.screen }
    let screen: String
    @StateObject private var hub: MeetingHub

    init(screen: String) {
        self.screen = screen
        let engine = MeetingSamples.engine(scenario: "live", access: screen == "refused" ? .refused : .granted, alerts: SampleAlerts())!
        let hub = MeetingHub(engine: engine, autoOpen: false)
        hub.notificationsOverride = true
        _hub = StateObject(wrappedValue: hub)
    }

    var body: some View {
        NavigationStack { MeetingSettingsScreen(hub: hub) }
            .task {
                if screen == "settings" {
                    hub.setEnabled(true)
                } else {
                    hub.recheckPermissions()
                }
            }
    }
}

// The background refresh, run straight from launch with no scene and no view, and a task that records what is done to it.
enum MeetingClosedLaunch {
    static var requested: Bool { CommandLine.arguments.contains("-MeetingClosedLaunch") }
    static var expires: Bool { CommandLine.arguments.contains("-MeetingExpire") }

    final class RecordingTask: MeetingBackgroundTask {
        private let lock = NSLock()
        private var done = [Bool]()
        private var handler: (@Sendable () -> Void)?
        var completions: [Bool] { lock.meetingLocked { done } }
        func setTaskCompleted(success: Bool) { lock.meetingLocked { done.append(success) } }
        func onExpire(_ handler: @escaping @Sendable () -> Void) { lock.meetingLocked { self.handler = handler } }
        func expire() { (lock.meetingLocked { handler })?() }
    }

    @MainActor
    static func runIfRequested() {
        guard requested else { return }
        let scenes = UIApplication.shared.connectedScenes.count
        let task = RecordingTask()
        let lock = NSLock()
        var reschedules = 0
        var worked = false
        MeetingBackground.perform(task, reschedule: { lock.meetingLocked { reschedules += 1 } }) {
            await MeetingBackground.runEngine(.background)
            lock.meetingLocked { worked = true }
        }
        if expires { task.expire() }
        Task {
            do { try await Task.sleep(for: .seconds(3)) } catch { return }
            let report: [String: Any] = [
                "scenesAtStart": scenes,
                "completions": task.completions,
                "expired": expires,
                "workFinished": lock.meetingLocked { worked },
                "reschedules": lock.meetingLocked { reschedules },
                "alertsScheduled": MeetingSamples.alerts.scheduledCount
            ]
            if let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
               let data = try? JSONSerialization.data(withJSONObject: report, options: [.sortedKeys]) {
                try? data.write(to: folder.appending(path: "meeting-closed-launch.json"))
            }
        }
    }
}
#endif
