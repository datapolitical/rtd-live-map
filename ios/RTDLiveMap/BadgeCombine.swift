import Foundation
import CoreGraphics

// Combining badges that sit on top of each other into one, as the website's "Combine overlapping badges" setting
// does (public/map.js layOutMarkerBadges). Pure geometry on screen points, so the same example runs in a test.

enum BadgeCombine {
    static let gap: CGFloat = 3              // BADGE_GAP: breathing room around each badge
    static let maxSpread: CGFloat = 56       // MAX_BADGE_GROUP_SPREAD_PX: badges farther apart than this never join
    static let passes = 4
    static let pointerReach: CGFloat = 10    // a badge's direction pointer sticks out this far

    // One vehicle's badge as the map shows it.
    struct Item: Equatable {
        let id: String
        let key: String          // the order the badges are swept in
        let x: CGFloat
        let y: CGFloat
        let halfWidth: CGFloat   // half the badge, without the gap
        let halfHeight: CGFloat
        let pointerAcross: Bool  // the direction pointer sticks out left or right (else up or down, or none)
        let pointer: Bool
        let route: String        // the badge's label; empty for a vehicle with no route
        let colorKey: String
        let guessed: Bool
        let selected: Bool

        fileprivate var box: CGRect {
            let reachX = pointer && pointerAcross ? BadgeCombine.pointerReach : 0
            let reachY = pointer && !pointerAcross ? BadgeCombine.pointerReach : 0
            let w = halfWidth + BadgeCombine.gap + reachX
            let h = halfHeight + BadgeCombine.gap + reachY
            return CGRect(x: x - w, y: y - h, width: 2 * w, height: 2 * h)
        }
    }

    // What one pile looks like when it is drawn as a single badge.
    struct Group: Equatable {
        let leader: String
        let members: [String]    // everyone in the pile, the leader first
        let label: String
        let colorKey: String?    // nil: the combined colours (several routes)
        let guessed: Bool
    }

    private struct Slot {
        var items: [Item]
        var leader: Item { items[0] }
    }

    // The piles with more than one badge. Everything not listed stays as it is. The selected badge is never folded
    // and nothing folds into it.
    static func fold(_ items: [Item]) -> [Group] {
        let order = items.sorted { a, b in
            if a.selected != b.selected { return a.selected }
            return a.key != b.key ? a.key < b.key : a.id < b.id
        }
        var slots: [Slot] = []
        for item in order {
            if !item.selected, let at = slots.firstIndex(where: { joins($0, item) }) {
                slots[at].items.append(item)
            } else {
                slots.append(Slot(items: [item]))
            }
        }
        // Folding changes who is near whom: sweep again until nothing joins, a few times at most.
        for _ in 0..<passes {
            var merged = false
            var i = 0
            while i < slots.count {
                var j = i + 1
                while j < slots.count {
                    if !slots[i].leader.selected, !slots[j].leader.selected, joins(slots[i], slots[j].leader) {
                        slots[i].items.append(contentsOf: slots[j].items)
                        slots.remove(at: j)
                        merged = true
                    } else {
                        j += 1
                    }
                }
                i += 1
            }
            if !merged { break }
        }
        return slots.filter { $0.items.count > 1 }.map(group)
    }

    private static func joins(_ slot: Slot, _ item: Item) -> Bool {
        let leader = slot.leader
        if leader.selected { return false }
        return leader.box.intersects(item.box) && hypot(leader.x - item.x, leader.y - item.y) <= maxSpread
    }

    // Label and colour of a pile: "×3" for vehicles with no route, the route when they all share one, otherwise the
    // first two routes and how many more.
    private static func group(_ slot: Slot) -> Group {
        let routes = slot.items.map(\.route).filter { !$0.isEmpty }
        var unique: [String] = []
        for route in routes where !unique.contains(route) { unique.append(route) }
        let guessed = slot.items.contains { $0.guessed }
        let ids = slot.items.map(\.id)
        if unique.isEmpty {
            return Group(leader: ids[0], members: ids, label: "×\(slot.items.count)", colorKey: "", guessed: guessed)
        }
        if unique.count == 1 {
            let key = slot.items.first { $0.route == unique[0] }?.colorKey ?? unique[0]
            return Group(leader: ids[0], members: ids, label: unique[0], colorKey: key, guessed: guessed)
        }
        var label = unique.prefix(2).joined(separator: " · ")
        if unique.count > 2 { label += " +\(unique.count - 2)" }
        return Group(leader: ids[0], members: ids, label: label, colorKey: nil, guessed: guessed)
    }
}
