import SwiftUI
import MapKit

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

    static func color(_ hex: String) -> UIColor {
        let rgb = Int(hex, radix: 16) ?? 0
        return UIColor(red: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                       blue: CGFloat(rgb & 255) / 255, alpha: 1)
    }

    // The web's colours: its table for a known route, its default tan for an unknown one,
    // and a dim brown for a vehicle with no route (display.mjs).
    init(_ key: String) {
        if key.isEmpty {
            fill = Self.color("594631")
            ink = Self.color("B99A73")
            return
        }
        let colors = Self.table[key] ?? Self.table[key == "FREE" ? "FreeRide" : key.uppercased()]
        fill = Self.color(colors?.first ?? "E1BC86")
        ink = Self.color(colors?.last ?? "0B0A09")
    }
}

private enum Palette {
    static let ink = Paint.color("0B0A09")
    static let tan = Paint.color("E1BC86")
    static let guess = Paint.color("FF8A1F")
    static let freeUnknown = Paint.color("6F6C66")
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

private final class StopPin: NSObject, MKAnnotation {
    let coordinate: CLLocationCoordinate2D
    let stop: Arrival
    let picked: Bool

    init(_ stop: Arrival, coordinate: CLLocationCoordinate2D, picked: Bool) {
        self.stop = stop
        self.coordinate = coordinate
        self.picked = picked
        super.init()
    }
}

private struct Appearance: Equatable {
    let look: MarkerLook
    let label: String
    let colorKey: String
    let selected: Bool
}

// One vehicle: a route badge with a pointer toward its direction of travel, the FreeRide circle, or a small
// dim dot. Drawn in code (app.css .vehicle-badge, .vehicle-direction-bulge, .vehicle-freeride-marker).
private final class BadgeView: MKAnnotationView {
    var activate: (() -> Void)?
    private var appearance: Appearance?
    private var pill = CGRect.zero
    private var scale: CGFloat = 1
    private var font = UIFont.systemFont(ofSize: 12.5, weight: .bold)
    private(set) var tapArea = CGRect.zero

    var pillCenter: CGPoint { CGPoint(x: pill.midX, y: pill.midY) }

    override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        isOpaque = false
        contentMode = .redraw
        collisionMode = .none
        displayPriority = .required
        canShowCallout = false
        isAccessibilityElement = true
        accessibilityTraits = .button
        frame.size = CGSize(width: 44, height: 44)
    }

    required init?(coder: NSCoder) { fatalError("Badge views are created by MapKit") }

    override func prepareForReuse() {
        super.prepareForReuse()
        appearance = nil
        activate = nil
        alpha = 1
    }

    // VoiceOver's double tap: pick this vehicle without a touch.
    override func accessibilityActivate() -> Bool {
        activate?()
        return activate != nil
    }

    func configure(look: MarkerLook, label: String, colorKey: String, selected: Bool,
                   priority: Float, accessibility: String) {
        zPriority = MKAnnotationViewZPriority(rawValue: priority)
        alpha = look.light == .faded && !selected ? Marker.fadedAlpha : 1
        accessibilityLabel = accessibility
        let next = Appearance(look: look, label: label, colorKey: colorKey, selected: selected)
        if next == appearance { return }
        appearance = next
        layoutShape(next)
        setNeedsDisplay()
    }

    private func layoutShape(_ item: Appearance) {
        font = UIFontMetrics(forTextStyle: .caption1)
            .scaledFont(for: UIFont.systemFont(ofSize: 12.5, weight: .bold), maximumPointSize: 19)
        var w: CGFloat
        var h: CGFloat
        scale = 1
        switch item.look.kind {
        case .badge:
            h = max(24, ceil(font.lineHeight) + 8)
            let text = ceil((item.label as NSString).size(withAttributes: [.font: font]).width)
            w = min(84, max(h, text + 16))
        case .dot:
            scale = 0.7
            w = 25 * 0.7
            h = 22 * 0.7
        case .freeRide:
            w = 14
            h = 14
        }
        let room: CGFloat = 26
        let size = CGSize(width: max(44, w + 2 * room), height: max(44, h + 2 * room))
        bounds = CGRect(origin: .zero, size: size)
        pill = CGRect(x: (size.width - w) / 2, y: (size.height - h) / 2, width: w, height: h)
        var area = pill.insetBy(dx: -5, dy: -5)
        if let direction = item.look.direction {
            let tip = pointer(direction).outer[1]
            area = area.union(CGRect(x: tip.x - 1, y: tip.y - 1, width: 2, height: 2))
        }
        if area.width < 34 { area = area.insetBy(dx: (area.width - 34) / 2, dy: 0) }
        if area.height < 34 { area = area.insetBy(dx: 0, dy: (area.height - 34) / 2) }
        tapArea = area
    }

    // A triangle whose base is tucked 4 points under the pill and whose tip is 9 points beyond it,
    // 16 wide at the base, with a white inside and a dark outline (app.css .vehicle-direction-bulge).
    private func pointer(_ direction: ServiceDirection) -> (outer: [CGPoint], inner: [CGPoint]) {
        let s = scale
        let base: CGPoint
        let along: CGVector
        switch direction {
        case .east: base = CGPoint(x: pill.maxX - 4 * s, y: pill.midY); along = CGVector(dx: 1, dy: 0)
        case .west: base = CGPoint(x: pill.minX + 4 * s, y: pill.midY); along = CGVector(dx: -1, dy: 0)
        case .north: base = CGPoint(x: pill.midX, y: pill.minY + 4 * s); along = CGVector(dx: 0, dy: -1)
        case .south: base = CGPoint(x: pill.midX, y: pill.maxY - 4 * s); along = CGVector(dx: 0, dy: 1)
        }
        let across = CGVector(dx: -along.dy, dy: along.dx)
        func at(_ forward: CGFloat, _ side: CGFloat) -> CGPoint {
            CGPoint(x: base.x + (along.dx * forward + across.dx * side) * s,
                    y: base.y + (along.dy * forward + across.dy * side) * s)
        }
        return ([at(0, 8), at(13, 0), at(0, -8)], [at(0, 6.24), at(10.14, 0), at(0, -6.24)])
    }

    private func polygon(_ points: [CGPoint]) -> UIBezierPath {
        let path = UIBezierPath()
        path.move(to: points[0])
        for point in points.dropFirst() { path.addLine(to: point) }
        path.close()
        return path
    }

    // A ring from `from` to `to` points outside the pill's edge.
    private func band(_ from: CGFloat, _ to: CGFloat, _ color: UIColor) {
        let middle = (from + to) / 2
        let path = UIBezierPath(roundedRect: pill.insetBy(dx: -middle, dy: -middle),
                                cornerRadius: pill.height / 2 + middle)
        path.lineWidth = to - from
        color.setStroke()
        path.stroke()
    }

    override func draw(_ rect: CGRect) {
        guard let item = appearance, let ctx = UIGraphicsGetCurrentContext() else { return }
        let look = item.look
        if item.selected {
            band(0, 2, Palette.ink.withAlphaComponent(0.9))
            band(2, 4, Palette.tan)
        }
        if look.guessed {
            if item.selected { band(4, 6, Palette.guess) } else { band(0, 2, Palette.guess) }
        }
        let dim = look.position != .current && !item.selected
        if dim {
            ctx.setAlpha(0.65)
            ctx.beginTransparencyLayer(auxiliaryInfo: nil)
        }
        let shadow = UIColor.black.withAlphaComponent(0.4).cgColor
        let radius = pill.height / 2

        if case .freeRide(let end) = look.kind {
            let fill: UIColor
            let edge: UIColor
            switch end {
            case .union: fill = .white; edge = Palette.ink
            case .civic: fill = Palette.ink; edge = .white
            case .unknown: fill = Palette.freeUnknown; edge = .white
            }
            ctx.setShadow(offset: CGSize(width: 0, height: 1), blur: 2, color: shadow)
            fill.setFill()
            UIBezierPath(ovalIn: pill).fill()
            ctx.setShadow(offset: .zero, blur: 0, color: nil)
            let ring = UIBezierPath(ovalIn: pill.insetBy(dx: 1, dy: 1))
            ring.lineWidth = 2
            if end == .unknown { ring.setLineDash([3, 2], count: 2, phase: 0) }
            edge.setStroke()
            ring.stroke()
        } else {
            if let direction = look.direction {
                let triangle = pointer(direction)
                ctx.setShadow(offset: CGSize(width: 0, height: 1), blur: 2, color: shadow)
                Palette.ink.setFill()
                polygon(triangle.outer).fill()
                ctx.setShadow(offset: .zero, blur: 0, color: nil)
                UIColor.white.setFill()
                polygon(triangle.inner).fill()
            }
            let paint = Paint(look.kind == .dot ? "" : item.colorKey)
            ctx.setShadow(offset: CGSize(width: 0, height: 1), blur: 2, color: shadow)
            paint.fill.setFill()
            UIBezierPath(roundedRect: pill, cornerRadius: radius).fill()
            ctx.setShadow(offset: .zero, blur: 0, color: nil)
            let border = UIBezierPath(roundedRect: pill.insetBy(dx: 0.75, dy: 0.75), cornerRadius: radius - 0.75)
            border.lineWidth = 1.5
            if look.position != .current { border.setLineDash([3, 2], count: 2, phase: 0) }
            (item.selected ? Palette.tan : Palette.ink).setStroke()
            border.stroke()
            if look.kind == .badge {
                let style = NSMutableParagraphStyle()
                style.alignment = .center
                style.lineBreakMode = .byClipping
                let line = ceil(font.lineHeight)
                (item.label as NSString).draw(
                    in: CGRect(x: pill.minX + 2, y: pill.midY - line / 2, width: pill.width - 4, height: line),
                    withAttributes: [.font: font, .foregroundColor: paint.ink, .paragraphStyle: style])
            }
        }
        if dim { ctx.endTransparencyLayer() }
    }
}

// A remaining stop of the selected trip: a small ring in the route colour, bigger and filled for the picked
// stop, which also shows its name and time (map.js drawTripStops).
private final class StopDotView: MKAnnotationView {
    private let caption = UILabel()
    private var picked = false
    private var color = UIColor.gray

    override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        isOpaque = false
        contentMode = .redraw
        canShowCallout = false
        isAccessibilityElement = false
        bounds = CGRect(x: 0, y: 0, width: 28, height: 28)
        caption.font = .systemFont(ofSize: 12, weight: .bold)
        caption.textColor = Palette.tan
        caption.backgroundColor = Palette.ink.withAlphaComponent(0.96)
        caption.textAlignment = .center
        caption.layer.cornerRadius = 6
        caption.layer.masksToBounds = true
        caption.isHidden = true
        addSubview(caption)
    }

    required init?(coder: NSCoder) { fatalError("Stop views are created by MapKit") }

    func configure(color: UIColor, picked: Bool, title: String) {
        self.color = color
        self.picked = picked
        zPriority = MKAnnotationViewZPriority(rawValue: picked ? 8 : 5)
        displayPriority = picked ? .required : .defaultLow
        collisionMode = picked ? .none : .circle
        caption.isHidden = !picked
        if picked {
            caption.text = " " + title + " "
            let fit = caption.sizeThatFits(CGSize(width: 240, height: 30))
            let width = min(240, fit.width + 4)
            caption.frame = CGRect(x: bounds.midX - width / 2, y: bounds.midY - 16 - 24, width: width, height: 24)
        }
        setNeedsDisplay()
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        let dark = traitCollection.userInterfaceStyle == .dark
        let radius: CGFloat = picked ? 9 : 4.5
        let weight: CGFloat = picked ? 3 : 2
        let circle = CGRect(x: bounds.midX - radius, y: bounds.midY - radius, width: radius * 2, height: radius * 2)
        let path = UIBezierPath(ovalIn: circle)
        (picked ? color : (dark ? Palette.tan : Palette.ink)).setFill()
        path.fill()
        let ring = UIBezierPath(ovalIn: circle.insetBy(dx: weight / 2 - 0.25, dy: weight / 2 - 0.25))
        ring.lineWidth = weight
        (picked ? Palette.ink : color).setStroke()
        ring.stroke()
    }
}

// The map view reports its own layout, so a followed vehicle can be kept in view when the card grows.
private final class TransitMKMapView: MKMapView {
    var laidOut: (() -> Void)?

    override func layoutSubviews() {
        super.layoutSubviews()
        laidOut?()
    }
}

struct TransitMap: UIViewRepresentable {
    let vehicles: [Vehicle]
    let routes: [String: Route]
    let selection: String?
    let selectedLine: String
    let stops: [Arrival]
    let pickedStop: Int?
    let following: Bool
    let command: MapCommand?
    let now: TimeInterval
    let showLocation: Bool
    let example: Bool
    let pick: (String) -> Void
    let pickStop: (Int) -> Void
    let dismiss: () -> Void
    let riderMoved: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> MKMapView {
        let map = TransitMKMapView()
        let coordinator = context.coordinator
        map.delegate = coordinator
        let config = MKStandardMapConfiguration(elevationStyle: .flat, emphasisStyle: .muted)
        config.pointOfInterestFilter = .excludingAll
        map.preferredConfiguration = config
        map.isPitchEnabled = false
        map.isRotateEnabled = false
        map.register(BadgeView.self, forAnnotationViewWithReuseIdentifier: "vehicle")
        map.register(StopDotView.self, forAnnotationViewWithReuseIdentifier: "stop")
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

        // Taps are read here, not through MapKit's selection, so a tap can step through a pile of vehicles
        // and a pan, pinch or double tap can end following (map.js dragstart, zoomstart).
        let tap = UITapGestureRecognizer(target: coordinator, action: #selector(Coordinator.tapped(_:)))
        let twice = UITapGestureRecognizer(target: coordinator, action: #selector(Coordinator.riderGesture(_:)))
        twice.numberOfTapsRequired = 2
        let pan = UIPanGestureRecognizer(target: coordinator, action: #selector(Coordinator.riderGesture(_:)))
        let pinch = UIPinchGestureRecognizer(target: coordinator, action: #selector(Coordinator.riderGesture(_:)))
        for gesture in [tap, twice, pan, pinch] as [UIGestureRecognizer] {
            gesture.delegate = coordinator
            map.addGestureRecognizer(gesture)
        }
        pan.maximumNumberOfTouches = 2
        map.laidOut = { [weak coordinator, weak map] in
            guard let coordinator, let map else { return }
            coordinator.keepSelectedInView(map, animated: false)
        }
        return map
    }

    func updateUIView(_ map: MKMapView, context: Context) {
        let delegate = context.coordinator
        delegate.parent = self
        delegate.following = following
        if map.showsUserLocation != showLocation { map.showsUserLocation = showLocation }
        delegate.sync(map)
        if let command, delegate.handled != command.token {
            delegate.handled = command.token
            delegate.run(command, in: map)
        } else {
            delegate.keepSelectedInView(map, animated: true)
        }
    }

    final class Coordinator: NSObject, MKMapViewDelegate, UIGestureRecognizerDelegate {
        var parent: TransitMap
        var handled: UUID?
        var following = false
        private var pins: [String: Pin] = [:]
        private var stopPins: [StopPin] = []
        private var line: MKPolyline?
        private var lineColor = UIColor.systemBlue
        private var tripKey = ""
        private var cycle = StackCycle()
        private var cycleSpot: CLLocationCoordinate2D?
        private var lastTap: (point: CGPoint, time: TimeInterval)?
        private var pendingDismiss: DispatchWorkItem?
        private var holdFollowUntil: TimeInterval = 0

        init(_ parent: TransitMap) { self.parent = parent }

        // MARK: Pins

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
            syncTrip(map)
        }

        private func configure(_ badge: BadgeView, _ pin: Pin) {
            let vehicle = pin.vehicle
            let selected = parent.selection == vehicle.id
            let look = Marker.look(vehicle, at: parent.now, selectedLine: parent.selectedLine)
            let south = Float(min(max((40.2 - vehicle.latitude) / 0.8, 0), 1))
            // Like the web: further south on top, a vehicle with no route under every one that has a route,
            // the selected one over all.
            let priority: Float = selected ? 1000 : (look.kind == .dot ? 10 + south * 280 : 310 + south * 480)
            badge.configure(look: look, label: pin.route.label, colorKey: pin.route.colorKey, selected: selected,
                            priority: priority, accessibility: Self.speech(pin, look))
            let id = vehicle.id
            badge.activate = { [weak self] in self?.parent.pick(id) }
        }

        private static func speech(_ pin: Pin, _ look: MarkerLook) -> String {
            let item = pin.vehicle
            var text: String
            switch look.kind {
            case .dot where !look.guessed:
                text = "No route reported, vehicle \(item.id)"
            case .dot:
                text = "Likely route FreeRide, vehicle \(item.id)"
            case .freeRide(let end):
                let toward = end == .union ? ", toward Union Station" : (end == .civic ? ", toward Civic Center" : "")
                text = "\(look.guessed ? "Likely route" : "Route") FreeRide\(toward), vehicle \(item.id)"
            case .badge:
                text = "\(look.guessed ? "Likely route" : "Route") \(pin.route.label), \(item.destination), vehicle \(item.id)"
            }
            if let direction = look.direction {
                text += ", heading \(direction)"
            }
            switch look.position {
            case .current: break
            case .old: text += ", last known position"
            case .unknown: text += ", position time unknown"
            }
            return text
        }

        // MARK: The selected trip's stops and line

        private func syncTrip(_ map: MKMapView) {
            let pin = parent.selection.flatMap { pins[$0] }
            let all: [Arrival] = pin == nil ? [] : parent.stops
            let upcoming = all.upcoming(at: parent.now).filter { $0.latitude != nil && $0.longitude != nil }
            let key = "\(pin?.vehicle.id ?? "")|\(pin?.route.colorKey ?? "")|\(parent.pickedStop ?? -1)|\(upcoming.map(\.id))|\(all.path.count)"
            if key == tripKey { return }
            tripKey = key
            map.removeAnnotations(stopPins)
            stopPins = []
            if let line { map.removeOverlay(line) }
            line = nil
            guard let pin else { return }
            let colour = Paint(pin.route.colorKey).fill
            lineColor = colour
            var path = all.path
            if path.count > 1 {
                let polyline = MKPolyline(coordinates: &path, count: path.count)
                line = polyline
                map.addOverlay(polyline, level: .aboveRoads)
            }
            stopPins = upcoming.map { stop in
                StopPin(stop, coordinate: CLLocationCoordinate2D(latitude: stop.latitude ?? 0, longitude: stop.longitude ?? 0),
                        picked: stop.id == parent.pickedStop)
            }
            map.addAnnotations(stopPins)
        }

        func mapView(_ map: MKMapView, rendererFor overlay: MKOverlay) -> MKOverlayRenderer {
            guard let polyline = overlay as? MKPolyline else { return MKOverlayRenderer(overlay: overlay) }
            let renderer = MKPolylineRenderer(polyline: polyline)
            renderer.strokeColor = lineColor.withAlphaComponent(0.8)
            renderer.lineWidth = 5
            renderer.lineCap = .round
            renderer.lineJoin = .round
            return renderer
        }

        func mapView(_ map: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
            if let pin = annotation as? Pin {
                let badge = map.dequeueReusableAnnotationView(withIdentifier: "vehicle", for: pin) as! BadgeView
                configure(badge, pin)
                return badge
            }
            if let stop = annotation as? StopPin {
                let dot = map.dequeueReusableAnnotationView(withIdentifier: "stop", for: stop) as! StopDotView
                dot.configure(color: lineColor, picked: stop.picked,
                              title: "\(stop.stop.stop)" + (stop.stop.time.map { " · " + DenverClock.string($0) } ?? ""))
                return dot
            }
            return nil
        }

        // Selection is handled by the tap recognizer; MapKit's own is cancelled.
        func mapView(_ map: MKMapView, didSelect view: MKAnnotationView) {
            if let annotation = view.annotation { map.deselectAnnotation(annotation, animated: false) }
        }

        // MARK: Gestures

        func gestureRecognizer(_ gesture: UIGestureRecognizer,
                               shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        @objc func riderGesture(_ gesture: UIGestureRecognizer) {
            guard gesture.state == .began || gesture.state == .ended else { return }
            if gesture is UITapGestureRecognizer && gesture.state != .ended { return }
            pendingDismiss?.cancel()
            cycle.reset()
            cycleSpot = nil
            lastTap = nil
            following = false
            parent.riderMoved()
        }

        @objc func tapped(_ gesture: UITapGestureRecognizer) {
            guard gesture.state == .ended, let map = gesture.view as? MKMapView else { return }
            let point = gesture.location(in: map)
            let time = ProcessInfo.processInfo.systemUptime
            pendingDismiss?.cancel()
            // The second tap of a double tap zooms the map; it is not a tap on whatever is under it.
            if let last = lastTap, time - last.time <= 0.35, hypot(last.point.x - point.x, last.point.y - point.y) < 40 {
                lastTap = nil
                return
            }
            lastTap = (point, time)
            let hit = vehicleStack(at: point, in: map)
            if !hit.isEmpty {
                var same = false
                if let spot = cycleSpot {
                    let at = map.convert(spot, toPointTo: map)
                    same = hypot(at.x - point.x, at.y - point.y) <= 12
                }
                if let result = cycle.tap(hit: hit, selected: parent.selection, sameSpot: same) {
                    if result.fresh { cycleSpot = map.convert(point, toCoordinateFrom: map) }
                    parent.pick(result.id)
                }
                return
            }
            if let stop = stopNear(point, in: map) {
                parent.pickStop(stop)
                return
            }
            // A tap on bare map closes the card, unless it turns out to be the start of a double tap.
            let work = DispatchWorkItem { [weak self] in
                self?.cycle.reset()
                self?.cycleSpot = nil
                self?.parent.dismiss()
            }
            pendingDismiss = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
        }

        // Every vehicle whose badge is under the finger, nearest first. A tap that misses all of them counts for
        // the nearest within 28 points (map.js markerTapPoint).
        private func vehicleStack(at point: CGPoint, in map: MKMapView) -> [String] {
            var inside: [(id: String, distance: CGFloat, z: Float)] = []
            var nearest: (id: String, distance: CGFloat)?
            for (id, pin) in pins {
                guard let view = map.view(for: pin) as? BadgeView, !view.isHidden else { continue }
                let centre = view.convert(view.pillCenter, to: map)
                let distance = hypot(centre.x - point.x, centre.y - point.y)
                if view.convert(view.tapArea, to: map).contains(point) {
                    inside.append((id, distance, view.zPriority.rawValue))
                }
                if nearest == nil || distance < nearest!.distance { nearest = (id, distance) }
            }
            if inside.isEmpty {
                if let nearest, nearest.distance <= 28 { return [nearest.id] }
                return []
            }
            return inside.sorted { a, b in
                if a.distance != b.distance { return a.distance < b.distance }
                if a.z != b.z { return a.z > b.z }
                return a.id < b.id
            }.map(\.id)
        }

        private func stopNear(_ point: CGPoint, in map: MKMapView) -> Int? {
            var best: (id: Int, distance: CGFloat)?
            for stop in stopPins {
                guard let view = map.view(for: stop) else { continue }
                let centre = view.convert(CGPoint(x: view.bounds.midX, y: view.bounds.midY), to: map)
                let distance = hypot(centre.x - point.x, centre.y - point.y)
                if distance <= 22, best == nil || distance < best!.distance { best = (stop.stop.id, distance) }
            }
            return best?.id
        }

        // MARK: Moving the map

        private func insets(_ map: MKMapView) -> UIEdgeInsets {
            // Clear of the status pill and the location button along the top.
            UIEdgeInsets(top: max(map.safeAreaInsets.top, 20) + 64, left: 40, bottom: 48, right: 40)
        }

        private func metersPerPoint(_ map: MKMapView) -> Double {
            guard map.bounds.width > 0 else { return 0 }
            return map.visibleMapRect.size.width / Double(map.bounds.width)
                * MKMetersPerMapPointAtLatitude(map.centerCoordinate.latitude)
        }

        private func move(_ map: MKMapView, to point: CLLocationCoordinate2D, street: Bool, animated: Bool) {
            if street, Framing.isFarOut(metersPerPoint: metersPerPoint(map)), map.bounds.width > 0 {
                let scale = Framing.streetMetersPerPoint
                let region = MKCoordinateRegion(center: point,
                                                latitudinalMeters: scale * Double(map.bounds.height),
                                                longitudinalMeters: scale * Double(map.bounds.width))
                map.setRegion(region, animated: animated)
            } else {
                map.setCenter(point, animated: animated)
            }
            holdFollowUntil = ProcessInfo.processInfo.systemUptime + 0.7
        }

        // map.js keepSelectedInView: only pans when the followed vehicle has left the usable area.
        func keepSelectedInView(_ map: MKMapView, animated: Bool) {
            guard following, let id = parent.selection, let pin = pins[id], map.bounds.width > 0,
                  ProcessInfo.processInfo.systemUptime >= holdFollowUntil else { return }
            let point = map.convert(pin.coordinate, toPointTo: map)
            guard let shift = Framing.pan(point: point, bounds: map.bounds.size, insets: insets(map)) else { return }
            let target = map.convert(CGPoint(x: map.bounds.midX + shift.dx, y: map.bounds.midY + shift.dy),
                                     toCoordinateFrom: map)
            holdFollowUntil = ProcessInfo.processInfo.systemUptime + 0.5
            map.setCenter(target, animated: animated && !UIAccessibility.isReduceMotionEnabled)
        }

        // map.js focusStopOnMap: leave the map alone when the stop is in plain view and the map is close enough;
        // otherwise bring it to the middle and zoom in only as far as street level.
        private func focusStop(_ point: CLLocationCoordinate2D, in map: MKMapView, animated: Bool) {
            let at = map.convert(point, toPointTo: map)
            let visible = Framing.pan(point: at, bounds: map.bounds.size, insets: insets(map)) == nil
            if visible && metersPerPoint(map) <= Framing.streetMetersPerPoint * 2 { return }
            move(map, to: point, street: true, animated: animated)
        }

        func run(_ command: MapCommand, in map: MKMapView) {
            guard let first = command.points.first else { return }
            let animated = !UIAccessibility.isReduceMotionEnabled
            switch command.kind {
            case .center:
                move(map, to: first, street: false, animated: animated)
            case .street:
                move(map, to: first, street: true, animated: animated)
            case .stop:
                focusStop(first, in: map, animated: animated)
            case .fit:
                if command.points.count == 1 {
                    move(map, to: first, street: true, animated: animated)
                    return
                }
                var rect = MKMapRect.null
                for point in command.points {
                    rect = rect.union(MKMapRect(origin: MKMapPoint(point), size: MKMapSize(width: 100, height: 100)))
                }
                map.setVisibleMapRect(rect, edgePadding: UIEdgeInsets(top: 115, left: 42, bottom: 45, right: 42),
                                      animated: animated)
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
