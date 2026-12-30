import XCTest
import UIKit
@testable import RTDLiveMap

// The gold minutes on the station and stop cards are text on a light panel in light mode: they need 4.5:1 there,
// and keep the map's own gold in dark mode.
final class GoldInkTests: XCTestCase {
    private func luminance(_ color: UIColor) -> Double {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        color.getRed(&r, green: &g, blue: &b, alpha: &a)
        func linear(_ v: CGFloat) -> Double { let c = Double(v); return c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }

    private func contrast(_ a: UIColor, _ b: UIColor) -> Double {
        let (x, y) = (luminance(a), luminance(b))
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    func testLightModeGoldTextIsReadableOnTheLightPanels() {
        let light = UITraitCollection(userInterfaceStyle: .light)
        let ink = MapInk.goldText.resolvedColor(with: light)
        let white = UIColor.white
        let palestGrey = UIColor(red: 0.949, green: 0.949, blue: 0.969, alpha: 1)    // the system's light grouped background
        XCTAssertGreaterThanOrEqual(contrast(ink, white), 4.5)
        XCTAssertGreaterThanOrEqual(contrast(ink, palestGrey), 4.5)
        XCTAssertLessThan(contrast(MapInk.gold, white), 2, "the map's gold would not have passed: that is why light mode has its own")
    }

    func testDarkModeKeepsTheMapsGold() {
        let dark = UITraitCollection(userInterfaceStyle: .dark)
        XCTAssertEqual(MapInk.goldText.resolvedColor(with: dark), MapInk.gold)
    }
}
