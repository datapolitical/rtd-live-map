import Foundation

// Sliding the badges that carry minutes apart so each can be read, and the order they are drawn in. A line-for-line port of
// public/badge-slide.mjs (the same examples run on both: shared/fixtures/rules.json, sections badgeSlide and stackOrder).
// Only buses that carry minutes are passed in. A bus's true position never changes: the offsets are drawn as a shift of the
// badge's view.
enum BadgeSlide {
    static let capPx = 11.0       // the farthest a badge is drawn from its true position, per axis
    static let minOverlapPx = 1.0 // overlaps this small are left alone
    static let passes = 12
    static let holdPx = 4.0       // a pair keeps its axis until clear of each other by more than this
    static let extraPx = 0.3      // a little past touching
    static let pointerMinPx = 1.0 // a pointer counts as landing on a badge when it reaches into it by more than this

    struct Box: Equatable {
        var left: Double
        var right: Double
        var top: Double
        var bottom: Double
    }

    // x and y are the vehicle's true position; left, right, top and bottom the badge's box as offsets from it.
    struct Item {
        var key: String
        var x: Double
        var y: Double
        var left: Double
        var right: Double
        var top: Double
        var bottom: Double
        var fixed = false      // the selected bus does not move; whoever overlaps it moves the whole way
        var seconds = 0.0      // until the bus arrives (the drawing order)
        var tip: Box?          // the heading pointer's box, as offsets from the true point
    }

    struct Offset: Equatable {
        var dx = 0.0
        var dy = 0.0
    }

    struct Result {
        var offsets: [String: Offset]
        var axes: [String: Int]
    }

    private struct Moving {
        var item: Item
        var dx = 0.0
        var dy = 0.0
    }

    private static func pairKey(_ a: String, _ b: String) -> String {
        a < b ? "\(a)\u{0}\(b)" : "\(b)\u{0}\(a)"
    }

    private static func overlap(_ a: Moving, _ b: Moving) -> (x: Double, y: Double) {
        (min(a.item.x + a.dx + a.item.right, b.item.x + b.dx + b.item.right)
            - max(a.item.x + a.dx + a.item.left, b.item.x + b.dx + b.item.left),
         min(a.item.y + a.dy + a.item.bottom, b.item.y + b.dy + b.item.bottom)
            - max(a.item.y + a.dy + a.item.top, b.item.y + b.dy + b.item.top))
    }

    static func slide(_ items: [Item], cap: Double = capPx, axes: [String: Int] = [:]) -> Result {
        var list = items.map { Moving(item: $0) }.sorted { a, b in
            if a.item.x != b.item.x { return a.item.x < b.item.x }
            if a.item.y != b.item.y { return a.item.y < b.item.y }
            return a.item.key < b.item.key
        }

        // The axes to remember: a pair that slid before stays on its axis until it is clear at its true positions.
        var held: [String: Int] = [:]
        for i in 0..<list.count {
            for j in 0..<i {
                let key = pairKey(list[i].item.key, list[j].item.key)
                guard let axis = axes[key] else { continue }
                let home = overlap(list[i], list[j])
                if home.x >= -holdPx && home.y >= -holdPx { held[key] = axis }
            }
        }

        var next = held
        for _ in 0..<passes {
            var moved = false
            for i in 0..<list.count {
                for j in 0..<i {
                    if list[i].item.fixed && list[j].item.fixed { continue }
                    let o = overlap(list[i], list[j])
                    if o.x <= minOverlapPx || o.y <= minOverlapPx { continue }
                    let key = pairKey(list[i].item.key, list[j].item.key)
                    let axis = next[key] ?? (o.y <= o.x ? 1 : 0) // 1: up and down, 0: sideways
                    next[key] = axis
                    let along = axis == 1 ? o.y : o.x
                    let aHome = axis == 1 ? list[i].item.y : list[i].item.x
                    let bHome = axis == 1 ? list[j].item.y : list[j].item.x
                    let sign = aHome >= bHome ? 1.0 : -1.0 // the one further along the axis goes the positive way
                    let eitherFixed = list[i].item.fixed || list[j].item.fixed
                    let share = eitherFixed ? along + 2 * extraPx : along / 2 + extraPx
                    if !list[i].item.fixed {
                        if axis == 1 { list[i].dy += sign * share } else { list[i].dx += sign * share }
                    }
                    if !list[j].item.fixed {
                        if axis == 1 { list[j].dy -= sign * share } else { list[j].dx -= sign * share }
                    }
                    moved = true
                }
            }
            for i in 0..<list.count {
                list[i].dx = min(max(list[i].dx, -cap), cap)
                list[i].dy = min(max(list[i].dy, -cap), cap)
            }
            if !moved { break }
        }

        func round(_ n: Double) -> Double {
            // 0.1 px steps, halves rounding up as the web's Math.round does; never -0
            let scaled = n * 10
            let floor = scaled.rounded(.down)
            let r = (scaled - floor >= 0.5 ? floor + 1 : floor) / 10
            return r == 0 ? 0 : r
        }
        var offsets: [String: Offset] = [:]
        for moving in list { offsets[moving.item.key] = Offset(dx: round(moving.dx), dy: round(moving.dy)) }
        return Result(offsets: offsets, axes: next)
    }

    // The boxes of two badges (with their offsets applied) overlap by more than the small margin.
    static func overlaps(_ a: Item, _ b: Item, _ offsetA: Offset = Offset(), _ offsetB: Offset = Offset()) -> Bool {
        let ox = min(a.x + offsetA.dx + a.right, b.x + offsetB.dx + b.right)
            - max(a.x + offsetA.dx + a.left, b.x + offsetB.dx + b.left)
        let oy = min(a.y + offsetA.dy + a.bottom, b.y + offsetB.dy + b.bottom)
            - max(a.y + offsetA.dy + a.top, b.y + offsetB.dy + b.top)
        return ox > minOverlapPx && oy > minOverlapPx
    }

    // The order the badges carrying minutes are drawn in, from the offsets: place 0 is on top. Where two overlap the one
    // arriving sooner is on top; where they do not but one's pointer lands on the other's badge, the badge pointed at is on
    // top; everything else goes by arrival. A ring of pointers gives way at the sooner bus.
    static func stackOrder(_ items: [Item], offsets: [String: Offset] = [:]) -> [String: Int] {
        let list = items.sorted { a, b in a.seconds != b.seconds ? a.seconds < b.seconds : a.key < b.key }
        func moved(_ item: Item) -> Offset { offsets[item.key] ?? Offset() }
        func box(_ item: Item, _ box: Box) -> (l: Double, r: Double, t: Double, b: Double) {
            let o = moved(item)
            return (item.x + o.dx + box.left, item.x + o.dx + box.right, item.y + o.dy + box.top, item.y + o.dy + box.bottom)
        }
        func lands(_ from: Item, _ onto: Item) -> Bool {
            guard let tip = from.tip else { return false }
            let p = box(from, tip)
            let q = box(onto, Box(left: onto.left, right: onto.right, top: onto.top, bottom: onto.bottom))
            return min(p.r, q.r) - max(p.l, q.l) > pointerMinPx && min(p.b, q.b) - max(p.t, q.t) > pointerMinPx
        }

        // above[k]: the badges that must be drawn above k.
        var above: [String: Set<String>] = [:]
        for item in list { above[item.key] = [] }
        for i in 0..<list.count {
            for j in (i + 1)..<max(list.count, i + 1) {
                let a = list[i] // arrives sooner
                let b = list[j]
                var top = a
                if !overlaps(a, b, moved(a), moved(b)) {
                    let aOnB = lands(a, b)
                    let bOnA = lands(b, a)
                    if aOnB && !bOnA { top = b }
                    else if !aOnB && !bOnA { continue }
                }
                above[top.key == a.key ? b.key : a.key]?.insert(top.key)
            }
        }

        // The top place goes to the sooner of the badges with nothing that must be above them; round a ring, to the
        // sooner of all that are left.
        var placed: [String: Int] = [:]
        var left = list
        while !left.isEmpty {
            let pick = left.firstIndex { item in (above[item.key] ?? []).allSatisfy { placed[$0] != nil } } ?? 0
            placed[left[pick].key] = placed.count
            left.remove(at: pick)
        }
        return placed
    }
}
