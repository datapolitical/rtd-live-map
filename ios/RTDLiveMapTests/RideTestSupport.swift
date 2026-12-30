import Foundation
import XCTest
#if canImport(RTDLiveMap)
@testable import RTDLiveMap
#else
@testable import RidesCore
#endif

// Made-up rides, vehicles and days for the tests. Nothing here came from a real rider.
enum Made {
    static func denver(_ year: Int, _ month: Int, _ day: Int, _ hour: Int = 12, _ minute: Int = 0) -> Date {
        Denver.calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
    }

    static func ride(route: String = "15", label: String? = nil, vehicle: String = "6142", at date: Date,
                     stop: String? = "Colfax & Speer", stopId: String? = "S6", direction: String = "Eastbound",
                     point: GeoPoint = GeoPoint(latitude: 39.7403, longitude: -104.9900), guessed: Bool = false,
                     origin: RideOrigin = .tapped) -> Ride {
        Ride(boardedAt: date, route: route, routeLabel: label ?? route, colorKey: route, vehicle: vehicle, trip: nil,
             direction: direction, destination: "East Colfax",
             boardingStop: stop.map { StopRef(name: $0, id: stopId, latitude: point.latitude, longitude: point.longitude, inferred: true) },
             leavingStop: nil, place: point, scheduledAt: nil, predictedAt: nil, origin: origin, routeGuessed: guessed)
    }

    // The last `count` weekday mornings before `now` that run weekday service, newest first.
    static func weekdays(before now: Date, count: Int, calendar: ServiceCalendar = ServiceCalendar()) -> [Date] {
        var found = [Date]()
        var day = Denver.startOfDay(now)
        while found.count < count {
            day = Denver.addDays(day, -1)
            if calendar.serviceDay(on: day) == .weekday { found.append(day) }
        }
        return found
    }

    // A commute: the same bus from the same stop at the same minute on each of these days (a few minutes of jitter).
    static func commute(on days: [Date], minute: Int = 8 * 60 + 10, route: String = "15", stop: String = "Colfax & Speer",
                        stopId: String = "S6", direction: String = "Eastbound",
                        point: GeoPoint = GeoPoint(latitude: 39.7403, longitude: -104.9900)) -> [Ride] {
        days.enumerated().map { index, day in
            ride(route: route, vehicle: "61\(40 + index % 7)", at: Denver.date(on: day, minuteOfDay: minute + [0, 2, -1, 3, 1][index % 5]),
                 stop: stop, stopId: stopId, direction: direction, point: point)
        }
    }
}
