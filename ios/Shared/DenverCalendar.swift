import Foundation

// Everything about days and clock times in this app is Denver time, whatever the phone's own zone says,
// because RTD's service days, schedules and the rider's commute are Denver's. Plain values and functions so
// the tests can run them with made-up dates, across daylight-saving changes.

enum Denver {
    static let zone = TimeZone(identifier: "America/Denver")!

    static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        calendar.locale = Locale(identifier: "en_US_POSIX")
        calendar.firstWeekday = 1   // weeks start on Sunday in the calendar grid
        return calendar
    }()

    // "2026-03-08": one Denver calendar day. Sorts correctly as text.
    static func key(_ date: Date) -> String {
        let parts = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    static func date(fromKey key: String) -> Date? {
        let pieces = key.split(separator: "-").compactMap { Int($0) }
        guard pieces.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: pieces[0], month: pieces[1], day: pieces[2], hour: 12))
    }

    static func startOfDay(_ date: Date) -> Date { calendar.startOfDay(for: date) }

    // Minutes since local midnight. A day that gains or loses an hour still reads as the clock on the wall.
    static func minuteOfDay(_ date: Date) -> Int {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
    }

    // The moment a wall-clock time falls on a given Denver day, or the next valid moment when the clock skips it.
    static func date(on day: Date, minuteOfDay minutes: Int) -> Date {
        let parts = calendar.dateComponents([.year, .month, .day], from: day)
        let wanted = DateComponents(year: parts.year, month: parts.month, day: parts.day,
                                    hour: minutes / 60, minute: minutes % 60)
        return calendar.date(from: wanted) ?? startOfDay(day).addingTimeInterval(TimeInterval(minutes * 60))
    }

    static func addDays(_ date: Date, _ days: Int) -> Date {
        calendar.date(byAdding: .day, value: days, to: date) ?? date.addingTimeInterval(TimeInterval(days * 86400))
    }

    static func daysBetween(_ from: Date, _ to: Date) -> Int {
        calendar.dateComponents([.day], from: startOfDay(from), to: startOfDay(to)).day ?? 0
    }

    static func weekday(_ date: Date) -> Int { calendar.component(.weekday, from: date) }   // 1 = Sunday

    // 9:41 AM, always with the Denver zone and a 12-hour clock like the rest of the app.
    static func clock(_ date: Date) -> String {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return clock(minutes: (parts.hour ?? 0) * 60 + (parts.minute ?? 0))
    }

    static func clock(minutes: Int) -> String {
        let hour = (minutes / 60) % 24
        let shown = hour % 12 == 0 ? 12 : hour % 12
        return "\(shown):" + String(format: "%02d", minutes % 60) + (hour < 12 ? " AM" : " PM")
    }
}

// Which timetable a day runs on. RTD publishes weekday, Saturday and Sunday/holiday service.
enum ServiceDay: String, Codable, CaseIterable {
    case weekday, saturday, sunday

    var title: String {
        switch self {
        case .weekday: return "weekdays"
        case .saturday: return "Saturdays"
        case .sunday: return "Sundays and holidays"
        }
    }
}

// Holidays that run Sunday service, plus any day the rider's data says otherwise (a changed schedule).
// The holiday list is this app's own assumption, not RTD's published calendar, which is why overrides exist.
struct ServiceCalendar: Equatable {
    var overrides: [String: ServiceDay] = [:]

    func serviceDay(on date: Date) -> ServiceDay {
        if let forced = overrides[Denver.key(date)] { return forced }
        switch Denver.weekday(date) {
        case 1: return .sunday
        case 7: return .saturday
        default: return Self.isHoliday(date) ? .sunday : .weekday
        }
    }

    static func isHoliday(_ date: Date) -> Bool {
        let parts = Denver.calendar.dateComponents([.year, .month, .day, .weekday, .weekdayOrdinal], from: date)
        guard let month = parts.month, let day = parts.day, let weekday = parts.weekday,
              let ordinal = parts.weekdayOrdinal else { return false }
        switch (month, day) {
        case (1, 1), (7, 4), (12, 25): return true
        default: break
        }
        if month == 5, weekday == 2 {   // Memorial Day: the last Monday of May
            return day + 7 > 31
        }
        if month == 9, weekday == 2, ordinal == 1 { return true }    // Labor Day
        if month == 11, weekday == 5, ordinal == 4 { return true }   // Thanksgiving
        return false
    }
}
