import Foundation
import BackgroundTasks
import UIKit

// The system's app-refresh task for calendar trips. This is the app's first background task, so a launch that no one sees
// has to be safe: nothing here reaches for a view or a screen, the task is always completed, exactly once, and the system's
// "time is up" call is handled.

protocol MeetingBackgroundTask: AnyObject {
    func onExpire(_ handler: @escaping @Sendable () -> Void)
    func setTaskCompleted(success: Bool)
}

extension BGTask: MeetingBackgroundTask {
    func onExpire(_ handler: @escaping @Sendable () -> Void) { expirationHandler = handler }
}

// Completes a task once, whichever of "work finished" and "time is up" comes first.
final class MeetingFinisher: @unchecked Sendable {
    private let task: MeetingBackgroundTask
    private let lock = NSLock()
    private var done = false
    private(set) var result: Bool?

    init(_ task: MeetingBackgroundTask) { self.task = task }

    func complete(success: Bool) {
        let first = lock.meetingLocked { () -> Bool in
            if done { return false }
            done = true
            result = success
            return true
        }
        if first { task.setTaskCompleted(success: success) }
    }
}

// The one engine the app uses, built when first needed: by the map screen, or by a background launch that has no screen.
@MainActor
enum MeetingLive {
    static let engine: MeetingEngine = make()

    private static func make() -> MeetingEngine {
        #if DEBUG
        if let sample = MeetingSamples.engine() { return sample }
        #endif
        return MeetingEngine(calendar: EventKitCalendar(), finder: AppleMapsPlaceFinder(), planner: MeetingPlanClient(),
                             locator: MeetingLocator(), alerts: MeetingNotifier(), store: UserDefaultsMeetingStore())
    }
}

enum MeetingBackground {
    static let identifier = "com.chrisfnicholson.RTDLiveMap.calendar-refresh"

    // Called once, from the app delegate's launch, before the app finishes starting (the system requires that).
    @MainActor
    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { @Sendable task in MeetingBackground.handle(task) }
        #if DEBUG
        MeetingClosedLaunch.runIfRequested()
        #endif
    }

    private static func handle(_ task: BGTask) {
        guard let refresh = task as? BGAppRefreshTask else {
            task.setTaskCompleted(success: false)
            return
        }
        perform(refresh, work: { await runEngine(.background) })
    }

    // Ask the system for the next refresh. Only while the switch is on. The system chooses the real time, and on the
    // simulator the request is refused, which is fine.
    static func schedule(now: Date = Date()) {
        let store = UserDefaultsMeetingStore()
        guard store.settings.enabled else { return }
        let request = BGAppRefreshTaskRequest(identifier: identifier)
        request.earliestBeginDate = MeetingRefreshRule.nextBackground(now: now, eventStart: store.record?.eventStart)
        try? BGTaskScheduler.shared.submit(request)
    }

    static func cancel() { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier) }

    // What a refresh does: set up the next one first, run the work, and complete the task once. If time runs out, the work
    // is cancelled and the task is completed as not finished.
    static func perform(_ task: MeetingBackgroundTask, reschedule: @escaping () -> Void = { MeetingBackground.schedule() },
                        work: @escaping () async -> Void) {
        reschedule()
        let finisher = MeetingFinisher(task)
        let job = Task {
            await work()
            finisher.complete(success: !Task.isCancelled)
        }
        task.onExpire {
            job.cancel()
            finisher.complete(success: false)
        }
    }

    static func runEngine(_ reason: MeetingRefreshReason) async {
        let engine = await MainActor.run { MeetingLive.engine }
        _ = await engine.run(reason)
    }

    // A background location wake-up the app already receives: plan again, inside the few seconds iOS allows.
    @MainActor
    static func locationWake() {
        guard UserDefaultsMeetingStore().settings.enabled else { return }
        var task = UIBackgroundTaskIdentifier.invalid
        task = UIApplication.shared.beginBackgroundTask(withName: "Calendar trips") {
            UIApplication.shared.endBackgroundTask(task)
        }
        let started = task
        Task {
            _ = await MeetingLive.engine.run(.wake)
            UIApplication.shared.endBackgroundTask(started)
        }
    }
}
