import Foundation

// What the phone keeps while calendar trips is on: the settings, and the little the alert needs (the event's id and start,
// where it is, the chosen trip). Turning the switch off erases all of it.

protocol MeetingStoring: AnyObject {
    var settings: MeetingSettings { get set }
    var record: MeetingPlanRecord? { get set }
    var dismissed: Set<String> { get set }      // events whose banner the rider closed
    var opened: Set<String> { get set }         // events the map already went to by itself
    var lastCycle: Date? { get set }            // when the planner was last asked
    var retryUntil: Date? { get set }           // the relay said to wait
    var alertMark: MeetingAlertMark? { get set }
    func erase()
}

extension MeetingStoring {
    // Old keys are dropped once their event is a day behind.
    func prune(now: Date) {
        let cutoff = now.addingTimeInterval(-86400)
        let keep: (String) -> Bool = { key in (MeetingEvent.start(ofKey: key) ?? now) > cutoff }
        let kept = dismissed.filter(keep)
        if kept != dismissed { dismissed = kept }
        let seen = opened.filter(keep)
        if seen != opened { opened = seen }
    }
}

private enum MeetingCoding {
    static func encoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        return encoder
    }

    static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        return decoder
    }
}

final class MemoryMeetingStore: MeetingStoring {
    private let lock = NSLock()
    private var _settings = MeetingSettings()
    private var _record: MeetingPlanRecord?
    private var _dismissed = Set<String>()
    private var _opened = Set<String>()
    private var _lastCycle: Date?
    private var _retryUntil: Date?
    private var _alertMark: MeetingAlertMark?

    init(settings: MeetingSettings = MeetingSettings()) { _settings = settings }

    var settings: MeetingSettings { get { lock.meetingLocked { _settings } } set { lock.meetingLocked { _settings = newValue } } }
    var record: MeetingPlanRecord? { get { lock.meetingLocked { _record } } set { lock.meetingLocked { _record = newValue } } }
    var dismissed: Set<String> { get { lock.meetingLocked { _dismissed } } set { lock.meetingLocked { _dismissed = newValue } } }
    var opened: Set<String> { get { lock.meetingLocked { _opened } } set { lock.meetingLocked { _opened = newValue } } }
    var lastCycle: Date? { get { lock.meetingLocked { _lastCycle } } set { lock.meetingLocked { _lastCycle = newValue } } }
    var retryUntil: Date? { get { lock.meetingLocked { _retryUntil } } set { lock.meetingLocked { _retryUntil = newValue } } }
    var alertMark: MeetingAlertMark? { get { lock.meetingLocked { _alertMark } } set { lock.meetingLocked { _alertMark = newValue } } }

    func erase() {
        lock.meetingLocked {
            _settings = MeetingSettings()
            _record = nil
            _dismissed = []
            _opened = []
            _lastCycle = nil
            _retryUntil = nil
            _alertMark = nil
        }
    }
}

final class UserDefaultsMeetingStore: MeetingStoring {
    private let defaults: UserDefaults
    private let lock = NSLock()
    private static let prefix = "meetings."
    private static let names = ["settings", "record", "dismissed", "opened", "lastCycle", "retryUntil", "alertMark"]

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    private func read<T: Decodable>(_ name: String, as type: T.Type) -> T? {
        guard let data = defaults.data(forKey: Self.prefix + name) else { return nil }
        return try? MeetingCoding.decoder().decode(T.self, from: data)
    }

    private func write<T: Encodable>(_ name: String, _ value: T?) {
        if let value, let data = try? MeetingCoding.encoder().encode(value) {
            defaults.set(data, forKey: Self.prefix + name)
        } else {
            defaults.removeObject(forKey: Self.prefix + name)
        }
    }

    var settings: MeetingSettings {
        get { lock.meetingLocked { read("settings", as: MeetingSettings.self) ?? MeetingSettings() } }
        set { lock.meetingLocked { write("settings", newValue) } }
    }

    var record: MeetingPlanRecord? {
        get { lock.meetingLocked { read("record", as: MeetingPlanRecord.self) } }
        set { lock.meetingLocked { write("record", newValue) } }
    }

    var dismissed: Set<String> {
        get { lock.meetingLocked { read("dismissed", as: Set<String>.self) ?? [] } }
        set { lock.meetingLocked { write("dismissed", newValue.isEmpty ? nil : newValue) } }
    }

    var opened: Set<String> {
        get { lock.meetingLocked { read("opened", as: Set<String>.self) ?? [] } }
        set { lock.meetingLocked { write("opened", newValue.isEmpty ? nil : newValue) } }
    }

    var lastCycle: Date? {
        get { lock.meetingLocked { read("lastCycle", as: Date.self) } }
        set { lock.meetingLocked { write("lastCycle", newValue) } }
    }

    var retryUntil: Date? {
        get { lock.meetingLocked { read("retryUntil", as: Date.self) } }
        set { lock.meetingLocked { write("retryUntil", newValue) } }
    }

    var alertMark: MeetingAlertMark? {
        get { lock.meetingLocked { read("alertMark", as: MeetingAlertMark.self) } }
        set { lock.meetingLocked { write("alertMark", newValue) } }
    }

    func erase() {
        lock.meetingLocked { for name in Self.names { defaults.removeObject(forKey: Self.prefix + name) } }
    }
}
