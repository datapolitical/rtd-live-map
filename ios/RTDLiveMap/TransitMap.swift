import SwiftUI
import MapKit

extension Vehicle {
    var coordinate: CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
    }
}

struct Paint {
    let fill: UIColor
    let ink: UIColor

    private static let table: [String: [String]] = {
        guard let url = Bundle.main.url(forResource: "RouteColors", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let result = try? JSONDecoder().decode([String: [String]].self, from: data)
        else { return [:] }
        return result
    }()

    init(_ key: String) {
        let colors = Self.table[key] ?? Self.table[key == "FREE" ? "FreeRide" : key.uppercased()]
        let hex = colors?.first ?? (key.isEmpty ? "AA3535" : "0076CE")
        let rgb = Int(hex, radix: 16) ?? 0x0076CE
        fill = UIColor(red: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                       blue: CGFloat(rgb & 255) / 255, alpha: 1)
        ink = colors?.last == "000000" ? .black : .white
    }
}

struct Focus {
    let token = UUID()
    let points: [CLLocationCoordinate2D]
}

private final class Pin: NSObject, MKAnnotation {
    @objc dynamic var coordinate: CLLocationCoordinate2D
    var vehicle: Vehicle
    var route: Route

    init(_ vehicle: Vehicle, _ route: Route) {
        self.vehicle = vehicle
        self.route = route
        coordinate = vehicle.coordinate
        super.init()
    }
}

private final class BadgeView: MKAnnotationView {
    private let label = UILabel()
    private let border = UIView()

    override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        frame.size = CGSize(width: 44, height: 44)
        label.textAlignment = .center
        label.font = .systemFont(ofSize: 14, weight: .heavy)
        label.adjustsFontSizeToFitWidth = true
        label.minimumScaleFactor = 0.7
        label.clipsToBounds = true
        border.isUserInteractionEnabled = false
        border.addSubview(label)
        addSubview(border)
        isAccessibilityElement = true
        accessibilityTraits = .button
        layer.shadowOpacity = 0.21
        layer.shadowRadius = 2
        layer.shadowOffset = CGSize(width: 0, height: 1)
    }

    required init?(coder: NSCoder) { fatalError("Badge views are created by MapKit") }

    func configure(pin: Pin, picked: Bool, muted: Bool) {
        let item = pin.vehicle
        let paint = Paint(pin.route.colorKey)
        let text = pin.route.label
        displayPriority = picked ? .required : .defaultHigh
        zPriority = picked ? .max : .defaultUnselected
        let group: String? = picked ? nil : "nearby"
        if clusteringIdentifier != group { clusteringIdentifier = group }
        drawBadge(text, paint.fill, paint.ink, rail: pin.route.isRail,
                  outline: item.isGuess ? .systemOrange : .white, picked: picked)
        alpha = muted && !picked ? 0.56 : 1
        let prefix = item.isGuess ? "Likely route" : "Route"
        accessibilityLabel = "\(prefix) \(text), \(item.destination), vehicle \(item.id)" +
            (muted ? ", last known position" : "")
    }

    func configure(count: Int) {
        alpha = 1
        displayPriority = .defaultHigh
        clusteringIdentifier = nil
        drawBadge(String(count), .init(red: 0.08, green: 0.17, blue: 0.26, alpha: 1),
                  .white, rail: false, outline: .white, picked: false)
        accessibilityLabel = "\(count) nearby vehicles, show list"
    }

    private func drawBadge(_ text: String, _ fill: UIColor, _ ink: UIColor, rail: Bool,
                           outline: UIColor, picked: Bool) {
        label.text = text
        label.textColor = ink
        label.backgroundColor = fill
        let h: CGFloat = picked ? 34 : 28
        let w = min(76, max(h, label.intrinsicContentSize.width + 14))
        bounds.size = CGSize(width: max(44, w + 8), height: 44)
        border.frame = CGRect(x: (bounds.width - w) / 2, y: (44 - h) / 2, width: w, height: h)
        border.backgroundColor = outline
        border.layer.cornerRadius = rail ? 8 : h / 2
        let inset: CGFloat = outline == .systemOrange ? 3 : 2
        label.frame = border.bounds.insetBy(dx: inset, dy: inset)
        label.layer.cornerRadius = border.layer.cornerRadius - inset
        layer.borderWidth = picked ? 3 : 0
        layer.cornerRadius = 15
        layer.borderColor = UIColor.label.cgColor
    }
}

struct TransitMap: UIViewRepresentable {
    let vehicles: [Vehicle]
    let routes: [String: Route]
    let selection: String?
    let focus: Focus?
    let now: TimeInterval
    let lastKnown: Bool
    let showLocation: Bool
    let example: Bool
    let pick: (String) -> Void
    let group: ([String]) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> MKMapView {
        let map = MKMapView()
        map.delegate = context.coordinator
        let config = MKStandardMapConfiguration(elevationStyle: .flat, emphasisStyle: .muted)
        config.pointOfInterestFilter = .excludingAll
        map.preferredConfiguration = config
        map.isPitchEnabled = false
        map.isRotateEnabled = false
        map.register(BadgeView.self, forAnnotationViewWithReuseIdentifier: "vehicle")
        map.register(BadgeView.self, forAnnotationViewWithReuseIdentifier: MKMapViewDefaultClusterAnnotationViewReuseIdentifier)
        var region = MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: 39.7455, longitude: -104.9926),
                                        latitudinalMeters: 3300, longitudinalMeters: 2100)
        if !example, let saved = UserDefaults.standard.array(forKey: "lastRegion") as? [Double],
           saved.count == 4, (0.0001...100).contains(saved[2]), (0.0001...180).contains(saved[3]) {
            let point = CLLocationCoordinate2D(latitude: saved[0], longitude: saved[1])
            if CLLocationCoordinate2DIsValid(point) {
                region = MKCoordinateRegion(center: point, span: MKCoordinateSpan(latitudeDelta: saved[2], longitudeDelta: saved[3]))
            }
        }
        map.setRegion(region, animated: false)
        return map
    }

    func updateUIView(_ map: MKMapView, context: Context) {
        let delegate = context.coordinator
        delegate.parent = self
        if map.showsUserLocation != showLocation { map.showsUserLocation = showLocation }
        delegate.sync(map)
        guard let focus, delegate.focused != focus.token, let first = focus.points.first else { return }
        delegate.focused = focus.token
        let animated = !UIAccessibility.isReduceMotionEnabled
        if focus.points.count == 1 {
            map.setRegion(MKCoordinateRegion(center: first, latitudinalMeters: 1350, longitudinalMeters: 900),
                          animated: animated)
        } else {
            var rect = MKMapRect.null
            for point in focus.points {
                rect = rect.union(MKMapRect(origin: MKMapPoint(point), size: MKMapSize(width: 100, height: 100)))
            }
            map.setVisibleMapRect(rect, edgePadding: UIEdgeInsets(top: 115, left: 42, bottom: 45, right: 42),
                                  animated: animated)
        }
    }

    final class Coordinator: NSObject, MKMapViewDelegate {
        var parent: TransitMap
        var focused: UUID?
        private var pins: [String: Pin] = [:]
        init(_ parent: TransitMap) { self.parent = parent }

        func sync(_ map: MKMapView) {
            let keep = Set(parent.vehicles.map(\.id))
            let removedIDs = pins.keys.filter { !keep.contains($0) }
            let removed = removedIDs.compactMap { pins.removeValue(forKey: $0) }
            if !removed.isEmpty { map.removeAnnotations(removed) }
            var added = [Pin]()
            for vehicle in parent.vehicles {
                let id = vehicle.line
                let line = parent.routes[id] ?? Route(label: id.isEmpty ? "?" : id, name: "", isRail: false, colorKey: id)
                if let pin = pins[vehicle.id] {
                    pin.vehicle = vehicle
                    pin.route = line
                    if pin.coordinate.latitude != vehicle.latitude || pin.coordinate.longitude != vehicle.longitude {
                        pin.coordinate = vehicle.coordinate
                    }
                    if let badge = map.view(for: pin) as? BadgeView { configure(badge, pin) }
                } else {
                    let pin = Pin(vehicle, line)
                    pins[vehicle.id] = pin
                    added.append(pin)
                }
            }
            if !added.isEmpty { map.addAnnotations(added) }
        }

        private func configure(_ badge: BadgeView, _ pin: Pin) {
            badge.configure(pin: pin, picked: parent.selection == pin.vehicle.id,
                            muted: parent.lastKnown || pin.vehicle.needsCaution(at: parent.now))
        }

        func mapView(_ map: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
            if let pin = annotation as? Pin {
                let badge = map.dequeueReusableAnnotationView(withIdentifier: "vehicle", for: pin) as! BadgeView
                configure(badge, pin)
                return badge
            }
            if let cluster = annotation as? MKClusterAnnotation {
                let badge = map.dequeueReusableAnnotationView(
                    withIdentifier: MKMapViewDefaultClusterAnnotationViewReuseIdentifier, for: cluster
                ) as! BadgeView
                badge.configure(count: cluster.memberAnnotations.count)
                return badge
            }
            return nil
        }

        func mapView(_ map: MKMapView, didSelect view: MKAnnotationView) {
            guard let annotation = view.annotation else { return }
            map.deselectAnnotation(annotation, animated: false)
            if let pin = annotation as? Pin { parent.pick(pin.vehicle.id) }
            if let cluster = annotation as? MKClusterAnnotation {
                parent.group(cluster.memberAnnotations.compactMap { ($0 as? Pin)?.vehicle.id })
            }
        }

        func mapView(_ map: MKMapView, regionDidChangeAnimated animated: Bool) {
            guard !parent.example else { return }
            let region = map.region
            UserDefaults.standard.set([region.center.latitude, region.center.longitude,
                                       region.span.latitudeDelta, region.span.longitudeDelta], forKey: "lastRegion")
        }
    }
}
