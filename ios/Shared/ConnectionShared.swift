import Foundation

// What "Will I make my connection?" shares between the app and the Live Activity: the bands that say how a spare reads,
// the words for each state, and the plain values the Lock Screen card is drawn from. The app and the widget extension
// both compile this file, so the card and the in-app card are one copy of the words. Nothing here reads a clock the
// caller did not hand in. The rest of the rules (stops, walks, meeting points) are in the app, in ConnectionLogic.swift.

enum Connection {
    static let maxTransferM = 250.0   // how far a stop may be from the one somebody gets off at to count as a connection
    static let maxMeetM = 400.0       // and when they picked the other bus themselves
    static let sameCornerM = 40.0     // stops this much alike in distance are as good as each other: the first one reached wins
    static let missShownS = 120.0     // a bus that leaves up to this long before they get there is still listed: predictions move
    static let closeS = -30.0         // a spare down to this is "close", not a miss: a prediction is not that exact
    static let longS = 20.0 * 60      // with this much to spare it is a wait more than a connection: listed, but quietly
    static let passedS = 90.0         // a call that leaves the feed this close to its time has happened; earlier, the feed just has no time
    static let walkMPerS = 1.25
    static let detour = 1.3           // streets are not straight lines
    static let crossS = 30.0          // the least it takes to get from one stop to another
    static let stationS = 60.0        // and from one gate to another at a station
    static let alongM = 60.0          // a route this close at alongStops of the stops ahead runs along the same street
    static let alongStops = 4
    static let sureS = 180.0          // to spare: "should make it"
    static let keptForS = 600.0       // a pair is kept this long past the other bus's time
    static let keptKey = "rtd-map-connection"
    static let waitS = 12.0           // no answer for this long: "No live times right now"
    static let overS = 5.0 * 60       // the card closes by itself this long after the other bus has left
    static let nearShown = 4

    // JavaScript's Math.round: halves go up.
    static func jsRound(_ value: Double) -> Double { (value + 0.5).rounded(.down) }

    // JavaScript's `a || b` on numbers: zero and a missing time are both "none".
    static func given(_ value: Double?) -> Double? {
        guard let value, value != 0, value.isFinite else { return nil }
        return value
    }
}

// Where a followed pair stands. `spare` is the seconds between getting there and the other one leaving, less the walk.
struct ConnectionNow: Equatable {
    enum State: String, Codable { case coming, there, left, skipped, unknown, waiting }
    enum Who: String, Codable { case mine, theirs }
    var state: State
    var who: Who?
    var arrive: Double
    var leave: Double
    var spare: Double
    var wait: Double?        // only for `there`: seconds until the other bus leaves
}

enum ConnectionTone: String, Codable { case good, close, bad, plain }

struct Verdict: Equatable {
    var text: String
    var left: String
    var tone: ConnectionTone
}

extension Connection {
    // How a spare reads: the words, the shorter words for a list, and the tone (good, close or bad). The one place the
    // bands are. This must stay the same as verdictOf in public/connection.mjs.
    static func verdictOf(_ spare: Double) -> Verdict {
        let minutes = Int((abs(spare) / 60).rounded(.down))
        let left: String
        if spare < 0 {
            left = "about \(max(1, Int(jsRound(-spare / 60)))) min short"
        } else if minutes > 0 {
            left = "\(minutes) min to spare"
        } else {
            left = "no time to spare"
        }
        if spare >= sureS { return Verdict(text: "You should make it", left: left, tone: .good) }
        if spare >= 60 { return Verdict(text: "You'll probably make it", left: left, tone: .good) }
        if spare >= closeS { return Verdict(text: "It will be close", left: spare < 0 ? "no time to spare" : left, tone: .close) }
        return Verdict(text: "You'll probably miss it", left: left, tone: .bad)
    }
}

// The answer the card gives for one state: the big words, the line under them and the tone. The in-app card and the Lock
// Screen card both take theirs from here.
enum ConnectionSay {
    struct Said: Equatable {
        var word: String
        var sub: String
        var tone: ConnectionTone
    }

    static func said(_ now: ConnectionNow, mineRail: Bool, theirsRoute: String, late: Bool = false) -> Said {
        let other = "The \(theirsRoute)"
        let verdict = Connection.verdictOf(now.spare)
        let waitMin = Int(((now.wait ?? 0) / 60).rounded(.down))
        let yours = mineRail ? "train" : "bus"
        switch now.state {
        case .coming:
            return Said(word: verdict.text, sub: verdict.left, tone: verdict.tone)
        case .there:
            let wait = waitMin > 0
            return Said(word: "You're there", sub: wait ? "\(other) leaves in \(waitMin) min" : "\(other) is leaving now",
                        tone: wait ? .good : .close)
        case .left:
            return Said(word: "\(other) has left", sub: "", tone: .plain)
        case .skipped:
            if now.who == .mine { return Said(word: "Your \(yours) won't stop there", sub: "RTD skips this stop", tone: .bad) }
            return Said(word: "\(other) isn't coming", sub: "RTD skips this stop or canceled it", tone: .bad)
        case .unknown:
            return Said(word: "Can't tell right now",
                        sub: "RTD gives no time for \(now.who == .mine ? "your \(yours)" : "the \(theirsRoute)")", tone: .plain)
        case .waiting:
            return late ? Said(word: "No live times right now", sub: "Still trying", tone: .plain)
                        : Said(word: "Updating…", sub: "Getting live times", tone: .plain)
        }
    }

    static func walkWords(_ seconds: Double) -> String {
        seconds >= 45 ? "\(max(1, Int(Connection.jsRound(seconds / 60)))) min walk" : ""
    }

    static func clock(_ seconds: Double) -> String { Denver.clock(Date(timeIntervalSince1970: seconds)) }
}

// MARK: The Lock Screen card

// The fixed part of the card: the two buses and where they meet. Short text only: with the state it must stay under four
// kilobytes, so the names are cut.
struct ConnectionInfo: Codable, Hashable {
    var mineTrip: String
    var theirsTrip: String
    var mineRoute: String
    var mineFill: String
    var mineInk: String
    var mineRail: Bool
    var theirsRoute: String
    var theirsFill: String
    var theirsInk: String
    var theirsRail: Bool
    var stopName: String      // where the first bus gets to (cut short)
    var gate: String          // where the other one leaves from, when it is a station gate (cut short)
    var walk: Double

    // The pair, by its two trips: a train that keeps its number but moves on to a new trip is another pair.
    var key: String { mineTrip + "|" + theirsTrip }
}

// What changes: where the pair stands, as of the relay's last answer. The card says "Not updated" two minutes after that
// answer, and once the app has ended the card because nothing will update it any more.
struct ConnectionActivityState: Codable, Hashable {
    var state: ConnectionNow.State
    var who: ConnectionNow.Who?
    var arrive: Double        // seconds since 1970
    var leave: Double
    var reportedAt: Date?     // when the relay last answered
    var notUpdated = false    // the app ended the card and nothing will update it

    static let freshSeconds: TimeInterval = 120

    // Two minutes after the relay's last answer, whatever the clock times are. The other bus having left is a fact that
    // does not age.
    var staleDate: Date? {
        if state == .left || notUpdated { return nil }
        return reportedAt.map { $0.addingTimeInterval(Self.freshSeconds) }
    }

    init(state: ConnectionNow.State, who: ConnectionNow.Who? = nil, arrive: Double, leave: Double, reportedAt: Date?, notUpdated: Bool = false) {
        self.state = state
        self.who = who
        self.arrive = arrive
        self.leave = leave
        self.reportedAt = reportedAt
        self.notUpdated = notUpdated
    }

    init(_ now: ConnectionNow, reportedAt: Date?) {
        self.init(state: now.state, who: now.who, arrive: now.arrive, leave: now.leave, reportedAt: reportedAt)
    }

    // The state the app's own card works from, at `now`: what is left of the other bus's wait is counted from the clock.
    func now(walk: Double, at date: Date) -> ConnectionNow {
        var shown = ConnectionNow(state: state, who: who, arrive: arrive, leave: leave,
                                  spare: Connection.jsRound(leave - arrive - walk), wait: nil)
        if state == .there { shown.wait = max(0, Connection.jsRound(leave - date.timeIntervalSince1970)) }
        return shown
    }

    // The whole minutes "The 24 leaves in N min" says when the card is drawn at `date`; nil when the line is not there (only
    // "You're there" has it). Plain text: it is as true as the moment it was drawn, so the app sends the card again each time
    // this number changes (ConnectionCardPlan.worthSending).
    func waitMinutes(at date: Date) -> Int? {
        guard state == .there else { return nil }
        return Int((max(0, Connection.jsRound(leave - date.timeIntervalSince1970)) / 60).rounded(.down))
    }
}

// The words and numbers on the card at one moment. Old data is never worded as current.
struct ConnectionCardText: Equatable {
    struct Leg: Equatable {
        var route: String
        var rail: Bool
        var fill: String
        var ink: String
        var what: String      // "gets to Colfax & York" / "leaves"
        var time: String      // "5:32 PM", or "–" when there is none to give
    }

    var word: String
    var sub: String
    var tone: ConnectionTone
    var legs: [Leg]
    var compact: String       // the island's trailing text: "7m"; empty when an icon is used
    var compactIcon: String?
    var current: Bool         // false whenever the data is old or not an answer about the times

    var spoken: String {
        var parts = [word]
        if !sub.isEmpty { parts.append(sub) }
        for leg in legs { parts.append("\(leg.route) \(leg.what)" + (leg.time == "–" ? "" : ", \(leg.time)")) }
        return parts.joined(separator: ". ")
    }

    static func compactSpare(_ spare: Double) -> String {
        if spare >= 60 { return "\(Int(spare / 60))m" }
        if spare >= 0 { return "0m" }
        return "-\(max(1, Int(Connection.jsRound(-spare / 60))))m"
    }

    static func make(info: ConnectionInfo, state: ConnectionActivityState, isStale: Bool, now: Date) -> ConnectionCardText {
        let age = state.reportedAt.map { max(0, now.timeIntervalSince($0)) }
        let old = state.notUpdated || isStale || state.state == .waiting || (age ?? .infinity) > ConnectionActivityState.freshSeconds

        func leg(mine: Bool, time: Double?) -> Leg {
            let what = mine ? "gets to \(info.stopName)" : "leaves" + (info.gate.isEmpty ? "" : " \(info.gate)")
            return Leg(route: mine ? info.mineRoute : info.theirsRoute, rail: mine ? info.mineRail : info.theirsRail,
                       fill: mine ? info.mineFill : info.theirsFill, ink: mine ? info.mineInk : info.theirsInk, what: what,
                       time: time.map { ConnectionSay.clock($0) } ?? "–")
        }

        // The other bus has gone: a fact that stays true.
        if state.state == .left {
            let said = ConnectionSay.said(state.now(walk: info.walk, at: now), mineRail: info.mineRail, theirsRoute: info.theirsRoute)
            return ConnectionCardText(word: said.word, sub: said.sub, tone: said.tone, legs: [], compact: "",
                                      compactIcon: "xmark.circle", current: false)
        }
        if old {
            let when = state.reportedAt.map { "As of " + ConnectionSay.clock($0.timeIntervalSince1970) } ?? "Update time unknown"
            return ConnectionCardText(word: "Not updated", sub: when, tone: .plain,
                                      legs: [leg(mine: true, time: state.arrive), leg(mine: false, time: state.leave)],
                                      compact: "", compactIcon: "clock.badge.exclamationmark", current: false)
        }
        let shown = state.now(walk: info.walk, at: now)
        let said = ConnectionSay.said(shown, mineRail: info.mineRail, theirsRoute: info.theirsRoute)
        let timed = state.state == .coming || state.state == .there
        var legs: [Leg] = []
        if state.state != .there { legs.append(leg(mine: true, time: timed ? state.arrive : nil)) }
        legs.append(leg(mine: false, time: timed ? state.leave : nil))
        var compact = ""
        var icon: String?
        switch state.state {
        case .coming: compact = compactSpare(shown.spare)
        case .there: icon = "checkmark.circle"
        case .skipped, .unknown: icon = "exclamationmark.triangle"
        case .left: icon = "xmark.circle"
        case .waiting: icon = "clock.badge.exclamationmark"
        }
        return ConnectionCardText(word: said.word, sub: said.sub, tone: said.tone, legs: legs, compact: compact, compactIcon: icon,
                                  current: state.state == .coming || state.state == .there)
    }
}

// The link the card carries, and how the app reads it back: it opens the app on the two buses.
enum ConnectionLink {
    static let host = "connection"

    static func url(mine: String, theirs: String) -> URL? {
        var parts = URLComponents()
        parts.scheme = RideLink.scheme
        parts.host = host
        parts.queryItems = [URLQueryItem(name: "mine", value: mine), URLQueryItem(name: "theirs", value: theirs)]
        return parts.url
    }

    static func parse(_ url: URL) -> (mine: String, theirs: String)? {
        guard url.scheme == RideLink.scheme, url.host == host,
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard let mine = value("mine"), let theirs = value("theirs"), !mine.isEmpty, !theirs.isEmpty else { return nil }
        return (mine, theirs)
    }
}
