import SwiftUI
import MapKit

struct Paint: Equatable {
    let fill: UIColor
    let ink: UIColor

    init(fill: UIColor, ink: UIColor) {
        self.fill = fill
        self.ink = ink
    }

    private static let table: [String: [String]] = {
        guard let url = Bundle.main.url(forResource: "RouteColors", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let result = try? JSONDecoder().decode([String: [String]].self, from: data)
        else { return [:] }
        return result
    }()

    // Every route the colour table knows, for the search's list of routes with nothing out now.
    static var knownKeys: [String] { table.keys.sorted() }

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

// How a badge shows when it is combined with others that lie on top of it.
private enum Fold: Equatable {
    case none
    case member    // drawn by another badge
    case leader(label: String, colorKey: String?, guessed: Bool, count: Int)
}

private final class Pin: NSObject, MKAnnotation {
    @objc dynamic var coordinate: CLLocationCoordinate2D
    var vehicle: Vehicle
    var route: Route
    var sign: MinutesSign?
    var fold = Fold.none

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
    let paint: Paint
    let selected: Bool
    let sign: MinutesSign?
}

// The size of a badge, shared by drawing and by combining overlapping ones.
private struct BadgeMetrics {
    let font: UIFont
    let width: CGFloat       // the pill, with the minutes' sign when there is one
    let height: CGFloat
    let signWidth: CGFloat
    let scale: CGFloat

    static func signFonts() -> (big: UIFont, small: UIFont, now: UIFont) {
        (.systemFont(ofSize: 11, weight: .bold), .systemFont(ofSize: 8, weight: .bold), .systemFont(ofSize: 9.5, weight: .bold))
    }

    static func signText(_ sign: MinutesSign) -> NSAttributedString {
        let fonts = signFonts()
        if sign.label == "now" {
            return NSAttributedString(string: "now", attributes: [.font: fonts.now, .foregroundColor: MapInk.ink])
        }
        let text = NSMutableAttributedString(string: String(sign.label.dropLast()),
                                             attributes: [.font: fonts.big, .foregroundColor: MapInk.gold])
        text.append(NSAttributedString(string: "m", attributes: [.font: fonts.small, .foregroundColor: MapInk.gold]))
        return text
    }

    static func make(_ kind: MarkerKind, label: String, sign: MinutesSign?) -> BadgeMetrics {
        let font = UIFontMetrics(forTextStyle: .caption1)
            .scaledFont(for: UIFont.systemFont(ofSize: 12.5, weight: .bold), maximumPointSize: 19)
        switch kind {
        case .badge:
            let h = max(24, ceil(font.lineHeight) + 8)
            let text = ceil((label as NSString).size(withAttributes: [.font: font]).width)
            let base = min(112, max(h, text + 16))
            var extra: CGFloat = 0
            if let sign { extra = ceil(signText(sign).size().width) + 10 }
            return BadgeMetrics(font: font, width: base + extra, height: h, signWidth: extra, scale: 1)
        case .dot:
            return BadgeMetrics(font: font, width: 25 * 0.7, height: 22 * 0.7, signWidth: 0, scale: 0.7)
        case .freeRide:
            return BadgeMetrics(font: font, width: 14, height: 14, signWidth: 0, scale: 1)
        }
    }
}

// One vehicle: a route badge with a pointer toward its direction of travel, the FreeRide circle, or a small
// dim dot. Drawn in code (app.css .vehicle-badge, .vehicle-direction-bulge, .vehicle-freeride-marker).
private final class BadgeView: MKAnnotationView {
    var activate: (() -> Void)?
    private var appearance: Appearance?
    private var pill = CGRect.zero
    private var scale: CGFloat = 1
    private var signWidth: CGFloat = 0
    private var slide = CGVector.zero   // how far the minutes' sign has slid from the vehicle's own place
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
        isHidden = false
        slide = .zero
        centerOffset = .zero
    }

    // VoiceOver's double tap: pick this vehicle without a touch.
    override func accessibilityActivate() -> Bool {
        activate?()
        return activate != nil
    }

    func configure(look: MarkerLook, label: String, paint: Paint, selected: Bool, sign: MinutesSign?,
                   priority: Float, accessibility: String) {
        zPriority = MKAnnotationViewZPriority(rawValue: priority)
        alpha = look.light == .faded && !selected ? Marker.fadedAlpha : 1
        accessibilityLabel = accessibility
        let next = Appearance(look: look, label: label, paint: paint, selected: selected,
                              sign: look.kind == .badge ? sign : nil)
        if next == appearance { return }
        appearance = next
        layoutShape(next)
        setNeedsDisplay()
    }

    private func layoutShape(_ item: Appearance) {
        let m = BadgeMetrics.make(item.look.kind, label: item.label, sign: item.sign)
        font = m.font
        scale = m.scale
        signWidth = m.signWidth
        let w = m.width
        let h = m.height
        let room: CGFloat = 26
        let size = CGSize(width: max(44, w + 2 * room), height: max(44, h + 2 * room))
        bounds = CGRect(origin: .zero, size: size)
        pill = CGRect(x: (size.width - w) / 2, y: (size.height - h) / 2, width: w, height: h)
        // The minutes grow the badge to the right only: the badge's own part stays on the vehicle.
        centerOffset = CGPoint(x: signWidth / 2 + slide.dx, y: slide.dy)
        var area = pill.insetBy(dx: -5, dy: -5)
        if let direction = item.look.direction {
            let tip = pointer(direction).outer[1]
            area = area.union(CGRect(x: tip.x - 1, y: tip.y - 1, width: 2, height: 2))
        }
        if area.width < 34 { area = area.insetBy(dx: (area.width - 34) / 2, dy: 0) }
        if area.height < 34 { area = area.insetBy(dx: 0, dy: (area.height - 34) / 2) }
        tapArea = area
    }

    // Overlapping minutes signs slide apart (badge-slide.mjs): the view moves, the vehicle's own place does not.
    func slideTo(_ move: CGVector) {
        if move == slide { return }
        slide = move
        centerOffset = CGPoint(x: signWidth / 2 + move.dx, y: move.dy)
    }

    // The badge with its minutes, and its heading pointer, as offsets from the vehicle's own place (the middle of the
    // badge without the minutes). Nil when there are no minutes on it.
    var slideGeometry: (box: BadgeSlide.Box, tip: BadgeSlide.Box?)? {
        guard signWidth > 0, let item = appearance, item.sign != nil else { return nil }
        let origin = CGPoint(x: pill.midX - signWidth / 2, y: pill.midY)
        let box = BadgeSlide.Box(left: pill.minX - origin.x, right: pill.maxX - origin.x,
                                 top: pill.minY - origin.y, bottom: pill.maxY - origin.y)
        var tip: BadgeSlide.Box?
        if let direction = item.look.direction {
            let points = pointer(direction).outer
            let xs = points.map(\.x)
            let ys = points.map(\.y)
            if let l = xs.min(), let r = xs.max(), let t = ys.min(), let b = ys.max() {
                tip = BadgeSlide.Box(left: l - origin.x, right: r - origin.x, top: t - origin.y, bottom: b - origin.y)
            }
        }
        return (box, tip)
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

    // The minutes at the badge's right end: a dark panel with gold figures, or solid gold with dark "now"
    // (app.css .vehicle-arrival).
    private func drawSign(_ sign: MinutesSign) {
        let area = CGRect(x: pill.maxX - signWidth, y: pill.minY, width: signWidth, height: pill.height)
        let panel = CGRect(x: area.minX + 3.6, y: area.minY + 3, width: area.width - 3.6 - 3, height: area.height - 6)
        let shape = UIBezierPath(roundedRect: panel, byRoundingCorners: [.topRight, .bottomRight],
                                 cornerRadii: CGSize(width: 7.2, height: 7.2))
        (sign.label == "now" ? MapInk.gold : MapInk.ink).setFill()
        shape.fill()
        let text = BadgeMetrics.signText(sign)
        let size = text.size()
        text.draw(at: CGPoint(x: panel.midX - size.width / 2, y: panel.midY - size.height / 2))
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
        if let sign = item.sign, sign.soon, look.kind == .badge {
            band(item.selected ? 6 : 2, item.selected ? 9 : 5, MapInk.gold.withAlphaComponent(0.55))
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
            let paint = look.kind == .dot ? Paint("") : item.paint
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
                    in: CGRect(x: pill.minX + 2, y: pill.midY - line / 2, width: pill.width - signWidth - 4, height: line),
                    withAttributes: [.font: font, .foregroundColor: paint.ink, .paragraphStyle: style])
                if let sign = item.sign, signWidth > 0 { drawSign(sign) }
            }
        }
        if dim { ctx.endTransparencyLayer() }
    }
}

// A remaining stop of the selected trip: a small ring in the route colour, bigger and filled for the picked
// stop (map.js drawTripStops). The picked stop's name and time are a separate marker, StopLabelView.
private final class StopDotView: MKAnnotationView {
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
    }

    required init?(coder: NSCoder) { fatalError("Stop views are created by MapKit") }

    func configure(color: UIColor, picked: Bool) {
        self.color = color
        self.picked = picked
        zPriority = MKAnnotationViewZPriority(rawValue: picked ? 8 : 5)
        displayPriority = picked ? .required : .defaultLow
        collisionMode = picked ? .none : .circle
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

// The picked stop's name and time ("Colfax & Logan · 5:05 AM") above its ring. A marker of its own, over every vehicle,
// as the web's tooltip is over its markers (map.js drawTripStops).
private final class StopLabelPin: NSObject, MKAnnotation {
    let coordinate: CLLocationCoordinate2D
    let text: String

    init(coordinate: CLLocationCoordinate2D, text: String) {
        self.coordinate = coordinate
        self.text = text
        super.init()
    }
}

private final class StopLabelView: MKAnnotationView {
    private let caption = UILabel()

    override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        isOpaque = false
        canShowCallout = false
        isAccessibilityElement = false
        isUserInteractionEnabled = false
        collisionMode = .none
        displayPriority = .required
        zPriority = .max
        caption.font = .systemFont(ofSize: 12, weight: .bold)
        caption.textColor = Palette.tan
        caption.backgroundColor = Palette.ink.withAlphaComponent(0.96)
        caption.textAlignment = .center
        caption.layer.cornerRadius = 6
        caption.layer.masksToBounds = true
        addSubview(caption)
    }

    required init?(coder: NSCoder) { fatalError("Stop labels are created by MapKit") }

    func configure(_ text: String) {
        caption.text = " " + text + " "
        let fit = caption.sizeThatFits(CGSize(width: 240, height: 30))
        let width = min(240, fit.width + 4)
        bounds = CGRect(x: 0, y: 0, width: width, height: 24)
        caption.frame = bounds
        centerOffset = CGPoint(x: 0, y: -28) // the caption sits 16 points above the ring, as before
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
    let scene: MapScene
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
    let pickHub: (String) -> Void
    let dismiss: () -> Void
    let riderMoved: () -> Void
    let viewChanged: (ViewInfo) -> Void
    let riderFixed: (RiderFix?) -> Void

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
        map.register(StopLabelView.self, forAnnotationViewWithReuseIdentifier: "stoplabel")
        map.register(CountView.self, forAnnotationViewWithReuseIdentifier: "count")
        map.register(FoundView.self, forAnnotationViewWithReuseIdentifier: "found")
        var region = MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: 39.7455, longitude: -104.9926),
                                        latitudinalMeters: 3300, longitudinalMeters: 2100)
        if !example, let saved = UserDefaults.standard.array(forKey: "lastRegion") as? [Double],
           saved.count == 4, (0.0001...100).contains(saved[2]), (0.0001...180).contains(saved[3]) {
            let point = CLLocationCoordinate2D(latitude: saved[0], longitude: saved[1])
            if CLLocationCoordinate2DIsValid(point) {
                region = MKCoordinateRegion(center: point, span: MKCoordinateSpan(latitudeDelta: saved[2], longitudeDelta: saved[3]))
            }
        }
        #if DEBUG
        // The screenshots of the minutes on the buses start close in on Colfax.
        if SampleSite.flag("-SampleStreet") {
            region = MKCoordinateRegion(center: CLLocationCoordinate2D(latitude: 39.7404, longitude: -104.9972),
                                        latitudinalMeters: 1500, longitudinalMeters: 700)
        }
        #endif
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
            coordinator.reportView(map)
        }
        return map
    }

    func updateUIView(_ map: MKMapView, context: Context) {
        let delegate = context.coordinator
        delegate.parent = self
        delegate.following = following
        if map.showsUserLocation != showLocation {
            map.showsUserLocation = showLocation
            if !showLocation { delegate.riderGone() }
        }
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
        private var stopLabel: StopLabelPin?
        private var slideAxes: [String: Int] = [:]   // which way each pair of minutes signs slid (kept so a pair does not flip)
        private var places: [String: Int] = [:]      // the drawing order of the buses carrying minutes, 0 on top
        private var counts: [String: CountPin] = [:]
        private var found: FoundPin?
        private var outlines: [HubPolygon] = []
        private var routeLines: [String: RoutePolyline] = [:]
        private var line: MKPolyline?
        private var lineColor = UIColor.systemBlue
        private var tripKey = ""
        private var cycle = StackCycle()
        private var cycleSpot: CLLocationCoordinate2D?
        private var lastTap: (point: CGPoint, time: TimeInterval)?
        private var pendingDismiss: DispatchWorkItem?
        private var holdFollowUntil: TimeInterval = 0
        private var reported: ViewInfo?
        private var combinePending = false

        init(_ parent: TransitMap) { self.parent = parent }

        // MARK: Pins

        func sync(_ map: MKMapView) {
            let scene = parent.scene
            let keep = Set(scene.vehicles.map(\.id))
            let removedIDs = pins.keys.filter { !keep.contains($0) }
            let removed = removedIDs.compactMap { pins.removeValue(forKey: $0) }
            if !removed.isEmpty { map.removeAnnotations(removed) }
            var added = [Pin]()
            for vehicle in scene.vehicles {
                let id = vehicle.line
                let line = parent.routes[id] ?? Route(label: id.isEmpty ? "?" : id, name: "", isRail: false, colorKey: id)
                let sign = scene.signs[vehicle.id]
                if let pin = pins[vehicle.id] {
                    pin.vehicle = vehicle
                    pin.route = line
                    pin.sign = sign
                    if pin.coordinate.latitude != vehicle.latitude || pin.coordinate.longitude != vehicle.longitude {
                        pin.coordinate = vehicle.coordinate
                    }
                    if let badge = map.view(for: pin) as? BadgeView { configure(badge, pin) }
                } else {
                    let pin = Pin(vehicle, line)
                    pin.sign = sign
                    pins[vehicle.id] = pin
                    added.append(pin)
                }
            }
            if !added.isEmpty { map.addAnnotations(added) }
            syncTrip(map)
            syncOverlays(map)
            scheduleCombine(map)
        }

        private static func delayPaint(_ band: DelayBand?) -> Paint {
            let hex = DelayBand.hex(band)
            return Paint(fill: Paint.color(hex.fill), ink: Paint.color(hex.ink))
        }

        private func configure(_ badge: BadgeView, _ pin: Pin) {
            let vehicle = pin.vehicle
            let selected = parent.selection == vehicle.id
            var look = Marker.look(vehicle, at: parent.now, selectedLine: parent.selectedLine)
            var label = pin.route.label
            var paint = Paint(pin.route.colorKey)
            var sign = pin.sign
            var speech = Self.speech(pin, look)
            // Colour by delay: a badge with a route is green, red or blue; one with no delay known is dim.
            if parent.scene.colourByDelay, look.kind == .badge, !vehicle.line.isEmpty {
                paint = Self.delayPaint(vehicle.delayBand)
                if let text = vehicle.delayText { speech += ", \(text.lowercased())" }
            }
            switch pin.fold {
            case .member:
                badge.isHidden = true
                return
            case .leader(let text, let key, let guessed, let count):
                label = text
                paint = key.map { Paint($0) } ?? Paint(fill: Paint.color("2B2724"), ink: Paint.color("F5EFE6"))
                look = MarkerLook(kind: .badge, guessed: guessed, direction: look.direction, position: look.position,
                                  light: look.light)
                sign = nil
                speech = "\(count) vehicles here: \(text)"
            case .none:
                break
            }
            if let sign { speech += ", due in \(sign.label == "now" ? "less than a minute" : sign.label.replacingOccurrences(of: "m", with: " minutes"))" }
            badge.isHidden = false
            let south = Float(min(max((40.2 - vehicle.latitude) / 0.8, 0), 1))
            // Like the web: further south on top, a vehicle with no route under every one that has a route,
            // the selected one over all.
            var priority: Float = selected ? 990 : (look.kind == .dot ? 10 + south * 280 : 310 + south * 480)
            if case .leader = pin.fold { priority = 900 }
            // The buses carrying minutes are over the rest, in the order the slide worked out (badge-slide.mjs stackOrder).
            else if !selected, sign != nil, let place = places[vehicle.id] { priority = Self.signPriority(place) }
            badge.configure(look: look, label: label, paint: paint, selected: selected, sign: sign,
                            priority: priority, accessibility: speech)
            let id = vehicle.id
            badge.activate = { [weak self] in self?.parent.pick(id) }
        }

        private static func signPriority(_ place: Int) -> Float {
            800 + Float(Arrivals.maxBubbles - min(place, Arrivals.maxBubbles)) * 4
        }

        private static func speech(_ pin: Pin, _ look: MarkerLook) -> String {
            let item = pin.vehicle
            var text: String
            switch look.kind {
            case .dot where !look.guessed:
                text = "No route reported, vehicle \(item.number)"
            case .dot:
                text = "Likely route FreeRide, vehicle \(item.number)"
            case .freeRide(let end):
                let toward = end == .union ? ", toward Union Station" : (end == .civic ? ", toward Civic Center" : "")
                text = "\(look.guessed ? "Likely route" : "Route") FreeRide\(toward), vehicle \(item.number)"
            case .badge:
                text = "\(look.guessed ? "Likely route" : "Route") \(pin.route.label), \(item.destination), vehicle \(item.number)"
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

        // MARK: Badges that lie on top of each other

        private func scheduleCombine(_ map: MKMapView) {
            if combinePending { return }
            combinePending = true
            DispatchQueue.main.async { [weak self, weak map] in
                guard let self, let map else { return }
                self.combinePending = false
                self.combine(map)
            }
        }

        // map.js layOutMarkerBadges: with the setting on, badges that overlap fold into one.
        private func combine(_ map: MKMapView) {
            var next: [String: Fold] = [:]
            if parent.scene.combineBadges, map.bounds.width > 0 {
                var items: [BadgeCombine.Item] = []
                let area = map.bounds.insetBy(dx: -80, dy: -80)
                for (id, pin) in pins {
                    guard map.view(for: pin) is BadgeView else { continue }
                    let point = map.convert(pin.coordinate, toPointTo: map)
                    guard area.contains(point) else { continue }
                    let look = Marker.look(pin.vehicle, at: parent.now, selectedLine: parent.selectedLine)
                    let size = BadgeMetrics.make(look.kind, label: pin.route.label, sign: pin.sign)
                    var pointer = look.direction != nil
                    if case .freeRide = look.kind { pointer = false }
                    items.append(BadgeCombine.Item(
                        id: id, key: "\(pin.route.label)|\(id)", x: point.x + size.signWidth / 2, y: point.y,
                        halfWidth: size.width / 2, halfHeight: size.height / 2,
                        pointerAcross: look.direction == .east || look.direction == .west, pointer: pointer,
                        route: pin.vehicle.line.isEmpty ? "" : pin.route.label, colorKey: pin.route.colorKey,
                        guessed: look.guessed, selected: id == parent.selection))
                }
                for group in BadgeCombine.fold(items) {
                    next[group.leader] = .leader(label: group.label, colorKey: group.colorKey, guessed: group.guessed,
                                                 count: group.members.count)
                    for member in group.members.dropFirst() { next[member] = .member }
                }
            }
            for (id, pin) in pins {
                let fold = next[id] ?? .none
                if pin.fold == fold { continue }
                pin.fold = fold
                if let badge = map.view(for: pin) as? BadgeView { configure(badge, pin) }
            }
            slide(map)
        }

        // The minutes' signs that lie on top of each other slide apart (badge-slide.mjs), as a shift of the badge's view: the
        // vehicle's own place never changes. Then the order they are drawn in, the sooner on top where two overlap.
        private func slide(_ map: MKMapView) {
            guard map.bounds.width > 0 else { return }
            let area = map.bounds.insetBy(dx: -80, dy: -80)
            var items: [BadgeSlide.Item] = []
            var views: [String: BadgeView] = [:]
            for (id, pin) in pins {
                guard let view = map.view(for: pin) as? BadgeView else { continue }
                views[id] = view
                guard !view.isHidden, let sign = pin.sign, let shape = view.slideGeometry else { continue }
                let point = map.convert(pin.coordinate, toPointTo: map)
                guard area.contains(point) else { continue }
                items.append(BadgeSlide.Item(key: id, x: point.x, y: point.y, left: shape.box.left, right: shape.box.right,
                                             top: shape.box.top, bottom: shape.box.bottom, fixed: id == parent.selection,
                                             seconds: sign.seconds, tip: shape.tip))
            }
            let result = BadgeSlide.slide(items, axes: slideAxes)
            slideAxes = result.axes
            let before = places
            places = BadgeSlide.stackOrder(items, offsets: result.offsets)
            for (id, view) in views {
                let offset = result.offsets[id]
                view.slideTo(offset.map { CGVector(dx: $0.dx, dy: $0.dy) } ?? .zero)
                if let place = places[id] {
                    if id != parent.selection { view.zPriority = MKAnnotationViewZPriority(rawValue: Self.signPriority(place)) }
                } else if before[id] != nil, let pin = pins[id] {
                    configure(view, pin) // no longer carries minutes: back to its ordinary place in the order
                }
            }
        }

        // MARK: Stations, counts, the route shown, the found stop

        private func syncOverlays(_ map: MKMapView) {
            let scene = parent.scene
            if outlines.map(\.hubId) != scene.outlines.map(\.id) {
                map.removeOverlays(outlines)
                outlines = scene.outlines.map { outline in
                    var points = outline.points
                    let polygon = HubPolygon(coordinates: &points, count: points.count)
                    polygon.hubId = outline.id
                    return polygon
                }
                map.addOverlays(outlines, level: .aboveRoads)
            }

            var wanted: [String: RouteLine] = [:]
            for item in scene.lines where item.key != scene.hiddenLine { wanted[item.key] = item }
            for (key, polyline) in routeLines where wanted[key]?.colorKey != polyline.colorKey || wanted[key] == nil {
                map.removeOverlay(polyline)
                routeLines[key] = nil
            }
            for (key, item) in wanted where routeLines[key] == nil {
                var points = item.points
                let polyline = RoutePolyline(coordinates: &points, count: points.count)
                polyline.key = key
                polyline.colorKey = item.colorKey
                routeLines[key] = polyline
                map.addOverlay(polyline, level: .aboveRoads)
            }

            let keepCounts = Set(scene.counts.map(\.id))
            for id in counts.keys where !keepCounts.contains(id) {
                if let pin = counts.removeValue(forKey: id) { map.removeAnnotation(pin) }
            }
            for marker in scene.counts {
                if let pin = counts[marker.id] {
                    pin.marker = marker
                    if pin.coordinate.latitude != marker.latitude || pin.coordinate.longitude != marker.longitude {
                        pin.coordinate = marker.coordinate
                    }
                    if let view = map.view(for: pin) as? CountView { view.configure(marker) }
                } else {
                    let pin = CountPin(marker)
                    counts[marker.id] = pin
                    map.addAnnotation(pin)
                }
            }

            if found?.place != scene.foundStop {
                if let found { map.removeAnnotation(found) }
                found = scene.foundStop.map(FoundPin.init)
                if let found { map.addAnnotation(found) }
            }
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
            if let stopLabel { map.removeAnnotation(stopLabel) }
            stopLabel = nil
            if let line { map.removeOverlay(line) }
            line = nil
            guard let pin else { return }
            let colour = Paint(pin.route.colorKey).fill
            lineColor = colour
            var path = all.path
            if path.count > 1 {
                let polyline = RoutePolyline(coordinates: &path, count: path.count)
                polyline.key = "card"
                polyline.colorKey = pin.route.colorKey
                line = polyline
                map.addOverlay(polyline, level: .aboveRoads)
            }
            stopPins = upcoming.map { stop in
                StopPin(stop, coordinate: CLLocationCoordinate2D(latitude: stop.latitude ?? 0, longitude: stop.longitude ?? 0),
                        picked: stop.id == parent.pickedStop)
            }
            map.addAnnotations(stopPins)
            if let picked = stopPins.first(where: \.picked) {
                let text = picked.stop.stop + (picked.stop.time.map { " · " + DenverClock.string($0) } ?? "")
                stopLabel = StopLabelPin(coordinate: picked.coordinate, text: text)
                map.addAnnotation(stopLabel!)
            }
        }

        func mapView(_ map: MKMapView, rendererFor overlay: MKOverlay) -> MKOverlayRenderer {
            if let polygon = overlay as? HubPolygon {
                // The stations' outline: dashed orange, no fill (map.js hub catchment).
                return HubOutlineRenderer(polygon: polygon)
            }
            guard let polyline = overlay as? MKPolyline else { return MKOverlayRenderer(overlay: overlay) }
            let renderer = MKPolylineRenderer(polyline: polyline)
            let key = (polyline as? RoutePolyline)?.colorKey
            renderer.strokeColor = (key.map { Paint($0).fill } ?? lineColor).withAlphaComponent(0.8)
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
                dot.configure(color: lineColor, picked: stop.picked)
                return dot
            }
            if let label = annotation as? StopLabelPin {
                let view = map.dequeueReusableAnnotationView(withIdentifier: "stoplabel", for: label) as! StopLabelView
                view.configure(label.text)
                return view
            }
            if let pin = annotation as? CountPin {
                let view = map.dequeueReusableAnnotationView(withIdentifier: "count", for: pin) as! CountView
                view.configure(pin.marker)
                return view
            }
            if let pin = annotation as? FoundPin {
                let view = map.dequeueReusableAnnotationView(withIdentifier: "found", for: pin) as! FoundView
                view.configure(pin.place)
                return view
            }
            return nil
        }

        func mapView(_ map: MKMapView, didAdd views: [MKAnnotationView]) {
            if views.contains(where: { $0 is BadgeView }) { scheduleCombine(map) }
        }

        // Selection is handled by the tap recognizer; MapKit's own is cancelled.
        func mapView(_ map: MKMapView, didSelect view: MKAnnotationView) {
            if let annotation = view.annotation { map.deselectAnnotation(annotation, animated: false) }
        }

        // MARK: The map reports itself

        // The edges of what is on screen and how close in it is, for the stations, the minutes and the search.
        func reportView(_ map: MKMapView) {
            guard map.bounds.width > 0, map.bounds.height > 0 else { return }
            let rect = map.visibleMapRect
            let northWest = MKMapPoint(x: rect.minX, y: rect.minY).coordinate
            let southEast = MKMapPoint(x: rect.maxX, y: rect.maxY).coordinate
            let info = ViewInfo(south: southEast.latitude, north: northWest.latitude, west: northWest.longitude,
                                east: southEast.longitude, metresPerPoint: metersPerPoint(map))
            guard info != reported else { return }
            reported = info
            let report = parent.viewChanged
            DispatchQueue.main.async { report(info) }
        }

        func mapView(_ map: MKMapView, didUpdate userLocation: MKUserLocation) {
            guard let place = userLocation.location, place.horizontalAccuracy >= 0 else { return }
            func round5(_ value: Double) -> Double { (value * 100_000).rounded() / 100_000 }
            let fix = RiderFix(latitude: round5(place.coordinate.latitude), longitude: round5(place.coordinate.longitude),
                               accuracy: place.horizontalAccuracy.rounded())
            let report = parent.riderFixed
            DispatchQueue.main.async { report(fix) }
        }

        func riderGone() {
            let report = parent.riderFixed
            DispatchQueue.main.async { report(nil) }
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
            if let hub = hubNear(point, in: map) {
                parent.pickHub(hub)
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

        // A station's count under the finger (the yard's count does nothing).
        private func hubNear(_ point: CGPoint, in map: MKMapView) -> String? {
            for (id, pin) in counts where pin.marker.kind == .hub {
                guard let view = map.view(for: pin) as? CountView else { continue }
                if view.convert(view.tapArea, to: map).contains(point) { return id }
            }
            return nil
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
                let scale = Framing.framedMetersPerPoint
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

        // A stop found by the search: zoom 16 at least (about 1.8 m to a point), the stop a sixth of the screen above the
        // middle so the card at the bottom does not cover it (map.js showFoundStop).
        private func showFound(_ point: CLLocationCoordinate2D, in map: MKMapView, animated: Bool) {
            guard map.bounds.width > 0 else { return }
            let closest = Framing.streetMetersPerPoint / 2
            let scale = min(metersPerPoint(map), closest)
            let drop = Double(map.bounds.height) / 6 * scale / 111_320
            let centre = CLLocationCoordinate2D(latitude: point.latitude - drop, longitude: point.longitude)
            map.setRegion(MKCoordinateRegion(center: centre, latitudinalMeters: scale * Double(map.bounds.height),
                                             longitudinalMeters: scale * Double(map.bounds.width)), animated: animated)
            holdFollowUntil = ProcessInfo.processInfo.systemUptime + 0.7
        }

        // A route's vehicles all in view, but no closer than zoom 14: one bus alone must not zoom to street level.
        private func showRoute(_ points: [CLLocationCoordinate2D], in map: MKMapView, animated: Bool) {
            guard map.bounds.width > 0, !points.isEmpty else { return }
            var rect = MKMapRect.null
            for point in points {
                rect = rect.union(MKMapRect(origin: MKMapPoint(point), size: MKMapSize(width: 100, height: 100)))
            }
            let pad = UIEdgeInsets(top: 115, left: 42, bottom: 45, right: 42)
            let usableWidth = max(100, Double(map.bounds.width) - Double(pad.left + pad.right))
            let usableHeight = max(100, Double(map.bounds.height) - Double(pad.top + pad.bottom))
            let perMapPoint = MKMetersPerMapPointAtLatitude(MKMapPoint(x: rect.midX, y: rect.midY).coordinate.latitude)
            let closest = Framing.streetMetersPerPoint * 2   // zoom 14
            let width = max(rect.size.width, closest * usableWidth / perMapPoint)
            let height = max(rect.size.height, closest * usableHeight / perMapPoint)
            let wanted = MKMapRect(x: rect.midX - width / 2, y: rect.midY - height / 2, width: width, height: height)
            map.setVisibleMapRect(wanted, edgePadding: pad, animated: animated)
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
            case .found:
                showFound(first, in: map, animated: animated)
            case .route:
                showRoute(command.points, in: map, animated: animated)
            case .region:
                guard command.points.count == 2 else { return }
                let span = MKCoordinateSpan(latitudeDelta: command.points[1].latitude, longitudeDelta: command.points[1].longitude)
                map.setRegion(MKCoordinateRegion(center: first, span: span), animated: animated)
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
            reportView(map)
            scheduleCombine(map)
            guard !parent.example else { return }
            let region = map.region
            UserDefaults.standard.set([region.center.latitude, region.center.longitude,
                                       region.span.latitudeDelta, region.span.longitudeDelta], forKey: "lastRegion")
        }
    }
}
