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
    private(set) var backgroundOn = false
    private var session: AnyObject?      // a CLBackgroundActivitySession while following a vehicle (iOS 17 and later)
    private var owners = Set<String>()   // what keeps background location on: a followed vehicle, a followed connection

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
        } else if backgroundOn {
            // Updates stay on for a followed vehicle, but only coarse ones.
            manager.desiredAccuracy = kCLLocationAccuracyKilometer
            manager.distanceFilter = 500
        } else {
            manager.stopUpdatingLocation()
        }
        following = on
    }

    // One fix for the stop-near-you choice when a vehicle is followed. Nothing keeps running.
    func requestOnce() {
        guard allowed, !following, !backgroundOn else { return }
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        manager.requestLocation()
    }

    // While (and only while) a vehicle is followed: coarse location, which is what lets iOS keep the app running with
    // the phone locked. Must be started with the app open, with "While Using" permission. The phone shows its blue
    // location indicator while this is on. Needs UIBackgroundModes "location" in Info.plist.
    func startBackground(owner: String = "follow") {
        guard allowed else { return }
        owners.insert(owner)
        guard !backgroundOn else { return }
        if !following {
            manager.desiredAccuracy = kCLLocationAccuracyKilometer
            manager.distanceFilter = 500
            manager.activityType = .otherNavigation
        }
        manager.pausesLocationUpdatesAutomatically = false
        manager.allowsBackgroundLocationUpdates = true
        manager.showsBackgroundLocationIndicator = true
        if #available(iOS 17.0, *) { session = CLBackgroundActivitySession() }
        if !following { manager.startUpdatingLocation() }
        backgroundOn = true
    }

    func stopBackground(owner: String = "follow") {
        owners.remove(owner)
        guard backgroundOn, owners.isEmpty else { return }
        if #available(iOS 17.0, *) { (session as? CLBackgroundActivitySession)?.invalidate() }
        session = nil
        manager.allowsBackgroundLocationUpdates = false
        manager.showsBackgroundLocationIndicator = false
        manager.pausesLocationUpdatesAutomatically = true
        if !following { manager.stopUpdatingLocation() }
        backgroundOn = false
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        status = manager.authorizationStatus
        if !allowed, following || backgroundOn {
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
