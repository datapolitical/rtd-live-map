import Foundation

// Which calendar event the app plans a trip for, and whether it has a place the app can use.

// An event whose "place" is a video link or a phone line has no street to travel to.
enum MeetingOnline {
    // Words that only mean "not in a room": with a link, a meeting id or nothing else, there is no place.
    private static let onlineWords: Set<String> = [
        "zoom", "meeting", "video", "call", "online", "virtual", "teams", "microsoft", "google", "meet", "webex", "phone",
        "conference", "dial", "in", "skype", "facetime", "remote", "join", "link", "id", "passcode", "password", "pin",
        "webinar", "hangout", "hangouts", "slack", "huddle", "bluejeans", "gotomeeting", "chime", "number", "access", "code",
        "on", "via", "by", "the", "a", "an", "or", "and", "to", "us"
    ]

    static func hasLink(_ text: String) -> Bool {
        text.split(whereSeparator: { $0.isWhitespace }).contains { isLink(String($0)) }
    }

    static func isLink(_ word: String) -> Bool {
        let lower = word.lowercased()
        return lower.contains("://") || lower.hasPrefix("www.") || lower.hasPrefix("tel:") || lower.hasPrefix("mailto:")
    }

    // True when the text has no street place in it once links, meeting words and numbers are set aside.
    static func isOnlineOnly(_ text: String) -> Bool {
        var sawOnlineSign = false
        var sawWord = false
        var left = [String]()
        for token in text.split(whereSeparator: { $0.isWhitespace }).map({ String($0) }) {
            if isLink(token) { sawOnlineSign = true; sawWord = true; continue }
            for piece in token.split(whereSeparator: { $0 == "," || $0 == ";" || $0 == ":" || $0 == "-" || $0 == "(" || $0 == ")" }) {
                let bare = String(piece).lowercased().trimmingCharacters(in: .punctuationCharacters)
                if bare.isEmpty { continue }
                sawWord = true
                if onlineWords.contains(bare) {
                    if !fillers.contains(bare) { sawOnlineSign = true }
                    continue
                }
                if bare.allSatisfy({ $0.isNumber }) { continue }
                left.append(bare)
            }
        }
        return sawWord && sawOnlineSign && left.isEmpty
    }

    private static let fillers: Set<String> = ["in", "on", "the", "a", "an", "us", "via", "by", "or", "and", "to"]
}

enum MeetingPlaceText {
    // The words to look up: links removed, lines joined with commas. Nil when nothing is left.
    static func query(_ text: String) -> String? {
        let lines = text.split(whereSeparator: { $0.isNewline }).map { line -> String in
            line.split(whereSeparator: { $0.isWhitespace })
                .map { String($0) }
                .filter { !MeetingOnline.isLink($0) }
                .joined(separator: " ")
        }.filter { !$0.isEmpty }
        let joined = lines.joined(separator: ", ")
        return joined.isEmpty ? nil : joined
    }
}

struct MeetingFoundPlace: Equatable {
    var name: String
    var point: MeetingPoint
}

enum MeetingPlaceChoice {
    // The search area: greater Denver. A result outside it is a different city's place of the same name.
    static let south = 39.4, north = 40.2, west = -105.4, east = -104.5

    static func inArea(_ point: MeetingPoint) -> Bool {
        point.isValid && point.lat >= south && point.lat <= north && point.lon >= west && point.lon <= east
    }

    // One place only: a single result, or several that are the same spot (within 150 m). Anything else is a guess.
    static func confident(_ found: [MeetingFoundPlace]) -> MeetingFoundPlace? {
        let here = found.filter { inArea($0.point) }
        guard let first = here.first else { return nil }
        return here.allSatisfy({ $0.point.meters(to: first.point) <= 150 }) ? first : nil
    }
}

enum MeetingPicker {
    static let horizon: TimeInterval = 24 * 3600
    static let maxLookups = 5

    static func hasPlace(_ event: MeetingEvent) -> Bool {
        if let point = event.point, point.isValid { return true }
        if event.onlineOnly || MeetingOnline.isOnlineOnly(event.locationText) { return false }
        return MeetingPlaceText.query(event.locationText) != nil
    }

    // Events worth a trip, soonest first: not all day, not canceled, not declined, not started, inside the next 24 hours,
    // in a calendar that is on, not dismissed, and with a place.
    static func candidates(_ events: [MeetingEvent], now: Date, settings: MeetingSettings, dismissed: Set<String>) -> [MeetingEvent] {
        events.filter { event in
            !event.allDay && !event.canceled && !event.declined
                && event.start > now && event.start <= now.addingTimeInterval(horizon)
                && !settings.excludedCalendars.contains(event.calendarId)
                && !dismissed.contains(event.key)
                && hasPlace(event)
        }.sorted { ($0.start, $0.id) < ($1.start, $1.id) }
    }
}
