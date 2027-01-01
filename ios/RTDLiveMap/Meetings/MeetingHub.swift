import Foundation
import SwiftUI
import UIKit
import EventKit
import CoreLocation
import MapKit
import UserNotifications

// A request for the map: go to this trip's bus or stop. `automatic` is the map going there by itself on opening.
struct MeetingOpenRequest: Equatable {
    var token = UUID()
    var automatic: Bool
    var record: MeetingPlanRecord
}

// What the screens read and call. The decisions are in the plain files next to this one; this class keeps the answer, runs
// the foreground clock and carries the switch through its steps.
@MainActor
final class MeetingHub: ObservableObject {
    let engine: MeetingEngine
    let words: MeetingWords

    @Published private(set) var settings: MeetingSettings
    @Published private(set) var access: MeetingAccess
    @Published private(set) var outcome = MeetingOutcome()
    @Published private(set) var calendars = [MeetingCalendarInfo]()
    @Published private(set) var notificationsAllowed = true
    @Published private(set) var locationRefused = false
    @Published private(set) var busy = false
    @Published private(set) var request: MeetingOpenRequest?
    @Published var showDetail = false

    // The sample screens set this so that no system question covers the picture and the notification state reads as allowed.
    var notificationsOverride: Bool?

    // What the map is doing right now, asked for when the map might move by itself. Set by the map screen.
    var context: () -> MeetingOpenContext = { MeetingOpenContext() }
    private(set) var touched = false
    private let autoOpen: Bool
    private var active = false
    private var loop: Task<Void, Never>?
    private var changes: Task<Void, Never>?

    init(engine: MeetingEngine, words: MeetingWords = MeetingWords(), autoOpen: Bool = true) {
        self.engine = engine
        self.words = words
        self.autoOpen = autoOpen
        settings = engine.store.settings
        access = engine.calendar.access()
        calendars = access == .granted ? engine.calendar.calendars() : []
        NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.calendarChanged() }
        }
        MeetingTapRouter.shared.claim { [weak self] in self?.notificationTapped() }
    }

    static func standard() -> MeetingHub {
        #if DEBUG
        if MeetingSamples.active {
            let hub = MeetingHub(engine: MeetingLive.engine, autoOpen: false)
            hub.notificationsOverride = true
            return hub
        }
        #endif
        return MeetingHub(engine: MeetingLive.engine)
    }

    // What the banner shows: the kept plan, only while the feature is on and the calendar can be read.
    var shown: MeetingShown? { settings.enabled && access == .granted ? outcome.shown : nil }
    var enabled: Bool { settings.enabled && access != .refused }

    // MARK: Opening and closing the app

    func setActive(_ on: Bool) {
        guard on != active else { return }
        active = on
        guard on else {
            loop?.cancel()
            loop = nil
            return
        }
        touched = false
        access = engine.calendar.access()
        Task { notificationsAllowed = await notificationsNow() }
        guard settings.enabled else { return }
        startLoop()
        Task {
            await refresh(.opened)
            considerAutoOpen()
        }
    }

    // The rider touched the map, the locate button or the search: the map stays where they put it.
    func riderTouched() { touched = true }

    private func startLoop() {
        loop?.cancel()
        loop = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(60)) } catch { return }
                await self?.refresh(.timer)
            }
        }
    }

    private func calendarChanged() {
        guard active, settings.enabled else { return }
        changes?.cancel()
        changes = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            await self?.refresh(.calendarChanged)
        }
    }

    func refresh(_ reason: MeetingRefreshReason) async {
        guard settings.enabled else { return }
        let result = await engine.run(reason)
        guard settings.enabled else { return }
        outcome = result
        access = result.access == .undecided ? engine.calendar.access() : result.access
        if let locator = engine.locator as? MeetingLocator { locationRefused = locator.refused }
    }

    // MARK: The switch and its settings

    func setEnabled(_ on: Bool) {
        Task { if on { await enable() } else { await disable() } }
    }

    private func enable() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        if engine.calendar.access() != .granted { _ = await engine.calendar.requestAccess() }
        access = engine.calendar.access()
        guard access == .granted else { return }
        if notificationsOverride == nil, await AlertNotifier.status() == .notDetermined { _ = await AlertNotifier.ask() }
        notificationsAllowed = await notificationsNow()
        var next = engine.store.settings
        next.enabled = true
        engine.store.settings = next
        settings = next
        calendars = engine.calendar.calendars()
        if active { startLoop() }
        MeetingBackground.schedule()
        await refresh(.enabled)
    }

    private func disable() async {
        loop?.cancel()
        loop = nil
        changes?.cancel()
        settings.enabled = false          // hides the banner at once; the store is erased next
        await engine.shutDown()
        settings = engine.store.settings
        outcome = MeetingOutcome()
        request = nil
        showDetail = false
        MeetingBackground.cancel()
    }

    // The rider came back from iOS Settings, or opened the screen: read the permissions again.
    func recheckPermissions() {
        access = engine.calendar.access()
        if access == .granted && calendars.isEmpty { calendars = engine.calendar.calendars() }
        Task { notificationsAllowed = await notificationsNow() }
    }

    private func notificationsNow() async -> Bool {
        if let notificationsOverride { return notificationsOverride }
        return await AlertNotifier.allowed
    }

    func isIncluded(_ calendar: MeetingCalendarInfo) -> Bool { !settings.excludedCalendars.contains(calendar.id) }

    func setIncluded(_ calendar: MeetingCalendarInfo, _ on: Bool) {
        var next = settings
        next.excludedCalendars.removeAll { $0 == calendar.id }
        if !on { next.excludedCalendars.append(calendar.id) }
        save(next)
        Task { await refresh(.calendarChanged) }
    }

    func setLead(_ minutes: Int) {
        var next = settings
        next.leadMinutes = minutes
        save(next)
        resetAlert()
    }

    func setShowNames(_ on: Bool) {
        var next = settings
        next.showNames = on
        save(next)
        resetAlert()
    }

    private func save(_ next: MeetingSettings) {
        engine.store.settings = next
        settings = next
    }

    private func resetAlert() {
        guard let shown = outcome.shown else { return }
        Task { await engine.refreshAlert(shown) }
    }

    // MARK: The banner

    func dismissBanner() {
        guard let key = outcome.shown?.record.eventKey else { return }
        outcome.shown = nil
        showDetail = false
        Task { await engine.dismiss(eventKey: key) }
    }

    func bannerTapped() {
        guard let record = shown?.record else { return }
        guard record.hasTrip else {
            showDetail = true
            return
        }
        markOpened(record)
        request = MeetingOpenRequest(automatic: false, record: record)
    }

    // The rider tapped the alert, possibly with the app closed: plan if there is no answer yet, then go.
    func notificationTapped() {
        Task {
            if outcome.shown == nil { await refresh(.opened) }
            bannerTapped()
        }
    }

    private func markOpened(_ record: MeetingPlanRecord) {
        var seen = engine.store.opened
        seen.insert(record.eventKey)
        engine.store.opened = seen
    }

    // On opening the app near the time to leave: the map goes to the bus or stop by itself, once for each event, and only
    // when the rider is not busy with the map.
    func considerAutoOpen() {
        guard autoOpen, let record = outcome.shown?.record, settings.enabled else { return }
        var now = context()
        now.touched = now.touched || touched
        guard MeetingOpenRule.mayMove(now: engine.now(), record: record, alreadyOpened: engine.store.opened, context: now) else { return }
        markOpened(record)
        request = MeetingOpenRequest(automatic: true, record: record)
    }

    // The screens ask this just before the map moves by itself, in case the rider touched it while the bus was being found.
    func mayStillMove() -> Bool {
        var now = context()
        now.touched = now.touched || touched
        return !(now.followingBus || now.followingConnection || now.somethingOpen || now.touched)
    }

    // MARK: Apple Maps

    func openInAppleMaps(_ record: MeetingPlanRecord) {
        MeetingAppleMaps.open(to: record.destination, name: outcome.next?.placeName ?? shown?.placeName)
    }
}

enum MeetingAppleMaps {
    // The backup: Apple Maps' own transit directions to the place.
    static func open(to point: MeetingPoint, name: String?) {
        let place = MKMapItem(placemark: MKPlacemark(coordinate: CLLocationCoordinate2D(latitude: point.lat, longitude: point.lon)))
        place.name = (name?.isEmpty ?? true) ? "Destination" : name
        place.openInMaps(launchOptions: [MKLaunchOptionsDirectionsModeKey: MKLaunchOptionsDirectionsModeTransit])
    }
}

private struct MeetingsKey: EnvironmentKey {
    static let defaultValue: MeetingHub? = nil
}

extension EnvironmentValues {
    var meetings: MeetingHub? {
        get { self[MeetingsKey.self] }
        set { self[MeetingsKey.self] = newValue }
    }
}
