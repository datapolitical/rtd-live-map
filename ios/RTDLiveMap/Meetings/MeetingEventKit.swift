import Foundation
import EventKit
import CoreLocation

// The phone's calendar, read-only. Events are read when the app plans a trip and are never copied anywhere: the engine keeps
// only the id, the start, the coordinates and the chosen trip.
final class EventKitCalendar: MeetingCalendarSource {
    private let store = EKEventStore()

    func access() -> MeetingAccess {
        switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess: return .granted
        case .notDetermined: return .undecided
        default: return .refused          // denied, restricted, or "add only", which cannot read events
        }
    }

    func requestAccess() async -> Bool {
        (try? await store.requestFullAccessToEvents()) ?? false
    }

    func calendars() -> [MeetingCalendarInfo] {
        guard access() == .granted else { return [] }
        return store.calendars(for: .event)
            .map { MeetingCalendarInfo(id: $0.calendarIdentifier, title: $0.title, colorHex: "") }
            .sorted { $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
    }

    func events(from: Date, to: Date) -> [MeetingEvent] {
        guard access() == .granted else { return [] }
        let predicate = store.predicateForEvents(withStart: from, end: to, calendars: nil)
        return store.events(matching: predicate).compactMap(Self.convert)
    }

    private static func convert(_ event: EKEvent) -> MeetingEvent? {
        guard let id = event.eventIdentifier, let start = event.startDate, let end = event.endDate else { return nil }
        let text = event.location ?? event.structuredLocation?.title ?? ""
        var point: MeetingPoint?
        if let spot = event.structuredLocation?.geoLocation {
            let found = MeetingPoint(lat: spot.coordinate.latitude, lon: spot.coordinate.longitude)
            if found.isValid { point = found }
        }
        let declined = event.attendees?.contains { $0.isCurrentUser && $0.participantStatus == .declined } ?? false
        return MeetingEvent(id: id, title: event.title ?? "", start: start, end: end, allDay: event.isAllDay,
                            canceled: event.status == .canceled, declined: declined, calendarId: event.calendar?.calendarIdentifier ?? "",
                            locationText: text, point: point, onlineOnly: point == nil && MeetingOnline.isOnlineOnly(text))
    }
}
