import Foundation
import CoreLocation

// Where the phone is, for planning only. It never asks for permission (the map screen does that): with none, it says nothing.
// A position is used for the request and then dropped.
@MainActor
final class MeetingLocator: NSObject, MeetingLocating, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var waiting = [CheckedContinuation<MeetingPoint?, Never>]()
    private var timeout: Task<Void, Never>?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    var refused: Bool { manager.authorizationStatus == .denied || manager.authorizationStatus == .restricted }

    func current(maxAge: TimeInterval) async -> MeetingPoint? {
        let status = manager.authorizationStatus
        guard status == .authorizedWhenInUse || status == .authorizedAlways else { return nil }
        if let fix = manager.location, fix.horizontalAccuracy >= 0, abs(fix.timestamp.timeIntervalSinceNow) <= maxAge {
            return Self.point(fix)
        }
        return await withCheckedContinuation { continuation in
            waiting.append(continuation)
            guard waiting.count == 1 else { return }
            manager.requestLocation()
            timeout = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(10)) } catch { return }
                self?.finish(nil)
            }
        }
    }

    private static func point(_ fix: CLLocation) -> MeetingPoint? {
        let found = MeetingPoint(lat: fix.coordinate.latitude, lon: fix.coordinate.longitude)
        return found.isValid ? found : nil
    }

    // Every waiting caller gets the answer once.
    private func finish(_ fix: CLLocation?) {
        let callers = waiting
        waiting = []
        timeout?.cancel()
        timeout = nil
        let answer = fix.flatMap { Self.point($0) }
        for caller in callers { caller.resume(returning: answer) }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) { finish(locations.last) }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) { finish(nil) }
}
