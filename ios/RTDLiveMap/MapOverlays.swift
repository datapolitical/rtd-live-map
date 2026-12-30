import UIKit
import MapKit

// What the map draws besides the vehicles' own badges: a route's lines, the stations' dashed outlines, the counts
// that stand for folded vehicles, the ring on a found stop. Drawn in code, like the badges (app.css, map.js).

// A route's line for one direction; `key` is the trip group it belongs to.
final class RoutePolyline: MKPolyline {
    var key = ""
    var colorKey = ""
}

final class HubPolygon: MKPolygon {
    var hubId = ""
}

// The stations' outline as the web draws it (map.js hub catchment: orange, 4 wide, dashed 10 on 7 off, round ends, no
// fill). Drawn here in screen points, so the width and the dashes are the same at every zoom.
final class HubOutlineRenderer: MKOverlayRenderer {
    private let polygon: MKPolygon

    init(polygon: MKPolygon) {
        self.polygon = polygon
        super.init(overlay: polygon)
    }

    override func draw(_ mapRect: MKMapRect, zoomScale: MKZoomScale, in context: CGContext) {
        let count = polygon.pointCount
        guard count > 1, zoomScale > 0 else { return }
        let points = polygon.points()
        let path = CGMutablePath()
        for index in 0..<count {
            let point = self.point(for: points[index])
            if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        path.closeSubpath()
        context.addPath(path)
        context.setStrokeColor(MapInk.hub.withAlphaComponent(0.9).cgColor)
        context.setLineWidth(4 / zoomScale)
        context.setLineCap(.round)
        context.setLineJoin(.round)
        context.setLineDash(phase: 0, lengths: [10 / zoomScale, 7 / zoomScale])
        context.strokePath()
    }
}

enum MapInk {
    static let ink = Paint.color("0B0A09")
    static let tan = Paint.color("E1BC86")
    static let hub = Paint.color("F5A623")     // the stations' outline (map.js hub-catchment style)
    static let found = Paint.color("FFD83D")   // the ring on a found stop
    static let gold = Paint.color("FFCF3F")    // minutes on a bus
    // The same minutes as text on a light panel: pale gold on near-white is unreadable, so light mode gets a dark gold
    // (6.5:1 on white, 5.8:1 on the palest grey panel); dark mode keeps the map's gold.
    static let goldDark = Paint.color("7A5800")
    static let goldText = UIColor { $0.userInterfaceStyle == .dark ? MapInk.gold : MapInk.goldDark }
}

// The count of vehicles in a station, or in a yard, as one marker.
final class CountPin: NSObject, MKAnnotation {
    @objc dynamic var coordinate: CLLocationCoordinate2D
    var marker: CountMarker

    init(_ marker: CountMarker) {
        self.marker = marker
        coordinate = marker.coordinate
        super.init()
    }
}

final class CountView: MKAnnotationView {
    private var marker: CountMarker?
    private var text = ""
    private var font = UIFont.systemFont(ofSize: 13, weight: .bold)
    private var pill = CGRect.zero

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
        zPriority = MKAnnotationViewZPriority(rawValue: 700)
    }

    required init?(coder: NSCoder) { fatalError("Count views are created by MapKit") }

    var tapArea: CGRect { pill.insetBy(dx: -8, dy: -8) }
    var pillCenter: CGPoint { CGPoint(x: pill.midX, y: pill.midY) }

    func configure(_ marker: CountMarker) {
        if marker == self.marker { return }
        self.marker = marker
        font = UIFontMetrics(forTextStyle: .caption1)
            .scaledFont(for: UIFont.systemFont(ofSize: 13, weight: .bold), maximumPointSize: 19)
        text = "\(marker.label) \(marker.count)"
        let width = ceil((text as NSString).size(withAttributes: [.font: font]).width) + 22
        let height = max(28, ceil(font.lineHeight) + 10)
        let room: CGFloat = 8
        bounds = CGRect(x: 0, y: 0, width: width + 2 * room, height: height + 2 * room)
        pill = CGRect(x: room, y: room, width: width, height: height)
        accessibilityLabel = marker.kind == .hub
            ? "\(marker.label), \(marker.count) vehicles here. Double tap to \(marker.open ? "fold them in" : "show them")"
            : "\(marker.label) garage, \(marker.count) vehicles"
        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        guard let marker, let ctx = UIGraphicsGetCurrentContext() else { return }
        let radius = pill.height / 2
        let fill: UIColor
        let ink: UIColor
        let edge: UIColor
        switch marker.kind {
        case .hub:
            fill = marker.open ? MapInk.hub : MapInk.ink
            ink = marker.open ? MapInk.ink : .white
            edge = MapInk.hub
        case .garage:
            fill = Paint.color("594631")
            ink = Paint.color("E1BC86")
            edge = MapInk.ink
        }
        ctx.setShadow(offset: CGSize(width: 0, height: 1), blur: 2, color: UIColor.black.withAlphaComponent(0.4).cgColor)
        fill.setFill()
        UIBezierPath(roundedRect: pill, cornerRadius: radius).fill()
        ctx.setShadow(offset: .zero, blur: 0, color: nil)
        let border = UIBezierPath(roundedRect: pill.insetBy(dx: 1, dy: 1), cornerRadius: radius - 1)
        border.lineWidth = 2
        edge.setStroke()
        border.stroke()
        let style = NSMutableParagraphStyle()
        style.alignment = .center
        let line = ceil(font.lineHeight)
        (text as NSString).draw(in: CGRect(x: pill.minX, y: pill.midY - line / 2, width: pill.width, height: line),
                                withAttributes: [.font: font, .foregroundColor: ink, .paragraphStyle: style])
    }
}

// A stop found by the search: a gold ring around a dark dot (map.js found-stop marker).
final class FoundPin: NSObject, MKAnnotation {
    let coordinate: CLLocationCoordinate2D
    let place: StopPlace

    init(_ place: StopPlace) {
        self.place = place
        coordinate = place.coordinate
        super.init()
    }
}

final class FoundView: MKAnnotationView {
    override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        isOpaque = false
        contentMode = .redraw
        collisionMode = .none
        displayPriority = .required
        canShowCallout = false
        isAccessibilityElement = true
        bounds = CGRect(x: 0, y: 0, width: 36, height: 36)
        // Under the vehicles, as the web draws it (its trip-stops pane lies below the marker pane), so a bus at the
        // stop keeps its minutes in view.
        zPriority = MKAnnotationViewZPriority(rawValue: 6)
    }

    required init?(coder: NSCoder) { fatalError("Found-stop views are created by MapKit") }

    func configure(_ place: StopPlace) {
        accessibilityLabel = "Stop \(place.name)"
        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        let radius: CGFloat = 9
        let weight: CGFloat = 4
        let circle = CGRect(x: bounds.midX - radius, y: bounds.midY - radius, width: radius * 2, height: radius * 2)
        MapInk.ink.setFill()
        UIBezierPath(ovalIn: circle).fill()
        let ring = UIBezierPath(ovalIn: circle.insetBy(dx: weight / 2 - 0.25, dy: weight / 2 - 0.25))
        ring.lineWidth = weight
        MapInk.found.setStroke()
        ring.stroke()
    }
}
