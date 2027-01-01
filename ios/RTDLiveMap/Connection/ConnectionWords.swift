import Foundation

// What the "Will I make my connection?" cards say: the words of watchHtml, theirsHtml and mineHtml in
// public/connection.mjs, as plain values the views draw. Kept apart from the views so the tests can read them.

// The list of what can be caught: on its way, not available, a problem in words, or the groups.
enum CatchList: Equatable {
    case looking
    case unavailable
    case problem(String)
    case groups([ConnectionGroup])
}

struct CatchRow: Equatable {
    var trip: String
    var route: String
    var head: String
    var when: String         // "5:32 PM at Colfax & York"
    var left: String
    var tone: ConnectionTone
    var long: Bool           // so much to spare that it is a wait: drawn quietly
}

struct WatchLeg: Equatable {
    var route: String
    var rail: Bool
    var what: String         // "gets to Colfax & York" / "leaves Gate C"
    var more: String         // "1 min walk · not on the map yet"
    var time: String         // "5:32 PM", or "–" when there is none to give
}

struct WatchCard: Equatable {
    var state: ConnectionNow.State
    var word: String
    var sub: String
    var tone: ConnectionTone
    var legs: [WatchLeg]
    var nextTrip: String?
    var nextLabel: String?
    var showBoth: Bool
    var dimmed: Bool         // the last known times, while there is no new answer

    // What VoiceOver reads, the answer first.
    var spoken: String {
        var parts = [word]
        if !sub.isEmpty { parts.append(sub) }
        for leg in legs {
            parts.append("\(leg.route) \(leg.what)" + (leg.more.isEmpty ? "" : ", \(leg.more)") + (leg.time == "–" ? "" : ", \(leg.time)"))
        }
        return parts.joined(separator: ". ")
    }
}

enum ConnectionWords {
    static func clock(_ seconds: Double) -> String { ConnectionSay.clock(seconds) }

    static func walkWords(_ seconds: Double) -> String { ConnectionSay.walkWords(seconds) }

    // The pair being followed: the answer, then when each bus is at the stop, and no more than that. `next` is shown only
    // when this one is in doubt; `reporting`: the other bus is on the map; `late`: no live times for a while; `moved`: the
    // map was moved off the two buses by hand.
    static func watch(pair: ConnectionPair, now: ConnectionNow, next: NextBus? = nil, reporting: Bool = true,
                      late: Bool = false, moved: Bool = false) -> WatchCard {
        let mine = pair.mine
        let theirs = pair.theirs
        let said = ConnectionSay.said(now, mineRail: mine.rail, theirsRoute: theirs.route, late: late)
        // `waiting`: the last known times, dimmed, for a moment.
        let timed = now.state == .coming || now.state == .there || (now.state == .waiting && !late)
        let walk = walkWords(pair.walk)
        var more: [String] = []
        if now.state != .there, !walk.isEmpty { more.append(walk) }
        if timed, !reporting { more.append("not on the map yet") }
        var legs: [WatchLeg] = []
        if now.state != .there, now.state != .left {
            legs.append(WatchLeg(route: mine.route, rail: mine.rail, what: "gets to \(pair.at.stopName)", more: "",
                                 time: timed ? clock(now.arrive) : "–"))
        }
        if now.state != .left {
            legs.append(WatchLeg(route: theirs.route, rail: false, what: "leaves" + (pair.to.gate.isEmpty ? "" : " \(pair.to.gate)"),
                                 more: more.joined(separator: " · "), time: timed ? clock(now.leave) : "–"))
        }
        let sure = now.state == .coming && now.spare >= Connection.sureS
        var nextTrip: String?
        var nextLabel: String?
        if let next, !sure {
            nextTrip = next.trip
            nextLabel = "Next \(theirs.route): \(clock(next.time))"
        }
        return WatchCard(state: now.state, word: said.word, sub: said.sub, tone: said.tone, legs: legs, nextTrip: nextTrip, nextLabel: nextLabel,
                         showBoth: moved && now.state != .left, dimmed: now.state == .waiting)
    }

    // One line per route and destination: the first bus there is time for, or barely not, since predictions move. A picked
    // route shows more of its own (up to four). The lines are sorted for display only, by the time printed on each one,
    // soonest first; at the same minute the route's number, then the destination.
    static func rows(_ groups: [ConnectionGroup], route: String?) -> [CatchRow] {
        let shown = groups.flatMap { group -> [ConnectionDep] in
            if route != nil { return Array(group.deps.prefix(4)) }
            return [group.deps.first { $0.spare >= Connection.closeS } ?? group.deps.last].compactMap { $0 }
        }
        let ordered = shown.enumerated().sorted { a, b in
            let x = a.element, y = b.element
            let minuteX = (x.time / 60).rounded(.down), minuteY = (y.time / 60).rounded(.down)   // the line prints the minute
            if minuteX != minuteY { return minuteX < minuteY }
            let byNumber = Words.natural(x.route, y.route)
            if byNumber != .orderedSame { return byNumber == .orderedAscending }
            let byHead = Words.natural(x.head, y.head)
            if byHead != .orderedSame { return byHead == .orderedAscending }
            return a.offset < b.offset
        }.map(\.element)
        return ordered.map { dep in
            let verdict = Connection.verdictOf(dep.spare)
            return CatchRow(trip: dep.trip, route: dep.route, head: dep.head.isEmpty ? "Route \(dep.route)" : dep.head,
                            when: "\(clock(dep.time)) at \(dep.stop.stopName.isEmpty ? "your stop" : dep.stop.stopName)",
                            left: verdict.left, tone: verdict.tone, long: dep.spare >= Connection.longS)
        }
    }

    // "What do you want to catch?" and what it says under it.
    static let theirsTitle = "What do you want to catch?"

    static func theirsSub(mine: ConnectionBus, guessed: Bool) -> String {
        let on = "You're on the \(mine.route)" + (mine.head.isEmpty ? "" : " to \(mine.head)") + "."
        return guessed ? on : "\(on) Pick it here or tap it on the map."
    }

    // The words under the list when there is nothing to pick from yet or at all; nil when there is a list.
    static func theirsNote(_ list: CatchList, route: String?) -> String? {
        switch list {
        case .looking: return "Looking for connections…"
        case .unavailable: return "Live times aren't available right now."
        case .problem(let text): return text
        case .groups(let groups):
            if !groups.isEmpty { return nil }
            return route.map { "RTD's live feed has no \($0) you could catch." } ?? "RTD's live feed has no connections ahead."
        }
    }

    static let mineTitle = "Which bus are you on?"

    static func mineSub(near: Bool, located: Bool) -> String {
        near ? "Or tap it on the map." : located ? "None is right beside you. Tap yours on the map." : "Tap it on the map."
    }

    // A vehicle's row in the list of the ones beside the rider: the way it is going and its number.
    static func mineRowSub(_ vehicle: Vehicle) -> String {
        [vehicle.directionName, vehicle.number].filter { !$0.isEmpty }.joined(separator: " \u{00B7} ")
    }
}
