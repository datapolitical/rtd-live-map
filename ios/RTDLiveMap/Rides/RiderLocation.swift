import Foundation
import CoreLocation

// The rides layer's own view of where the phone is. It never asks for permission by itself: only when the rider
// turns on a feature that needs it. A position stays in memory and is never stored or sent anywhere.
@MainActor
final class RiderLocation: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var status = CLAuthorizationStatus.notDetermined
    @Published private(set) var last: CLLocation?
    var onFix: ((CLLocation) -> Void)?

    private let manager = CLLocationManager()
    private(set) var following = false

    override init() {
        super.init()
        manager.delegate = self
        status = manager.authorizationStatus
    }

    var allowed: Bool { status == .authorizedWhenInUse || status == .authorizedAlways }
    var always: Bool { status == .authorizedAlways }
    var refused: Bool { status == .denied || status == .restricted }

    // The newest fix the phone already has, when location is allowed. Never starts anything.
    var point: GeoPoint? {
        guard allowed, let fix = last ?? manager.location, fix.horizontalAccuracy >= 0,
              abs(fix.timestamp.timeIntervalSinceNow) < 600 else { return nil }
        return GeoPoint(latitude: fix.coordinate.latitude, longitude: fix.coordinate.longitude)
    }

    var accuracy: Double { (last ?? manager.location)?.horizontalAccuracy ?? 1_000 }

    func askWhenInUse() {
        if status == .notDetermined { manager.requestWhenInUseAuthorization() }
    }

    func askAlways() {
        if status == .notDetermined || status == .authorizedWhenInUse { manager.requestAlwaysAuthorization() }
    }

    // Fixes arrive while following. Only used while the app is open and the rider allowed ride suggestions.
    func follow(_ on: Bool) {
        guard on != following else { return }
        if on {
            guard allowed else { return }
            manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
            manager.distanceFilter = 10
            manager.activityType = .otherNavigation
            manager.startUpdatingLocation()
        } else {
            manager.stopUpdatingLocation()
        }
        following = on
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        status = manager.authorizationStatus
        if !allowed, following {
            manager.stopUpdatingLocation()
            following = false
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let fix = locations.last else { return }
        last = fix
        onFix?(fix)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        // A missing fix is not a problem to report: the features that use it simply wait.
    }
}
