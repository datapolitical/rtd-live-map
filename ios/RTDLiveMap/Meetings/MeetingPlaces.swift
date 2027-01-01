import Foundation
import MapKit
import CoreLocation

// Apple's place search, limited to greater Denver. It is asked only for an event that has an address or a name and no map
// pin; the engine accepts a result only when it is one confident place.
struct AppleMapsPlaceFinder: MeetingPlaceFinding {
    static let region = MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: 39.74, longitude: -104.99),
                                           span: MKCoordinateSpan(latitudeDelta: 1.0, longitudeDelta: 1.2))

    func find(_ text: String) async -> [MeetingFoundPlace] {
        let request = MKLocalSearch.Request()
        request.naturalLanguageQuery = text
        request.region = Self.region
        request.resultTypes = [.pointOfInterest, .address]
        guard let response = try? await MKLocalSearch(request: request).start() else { return [] }
        return response.mapItems.prefix(5).map {
            MeetingFoundPlace(name: $0.name ?? "", point: MeetingPoint(lat: $0.placemark.coordinate.latitude, lon: $0.placemark.coordinate.longitude))
        }
    }
}
