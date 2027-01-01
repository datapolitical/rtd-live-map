import XCTest
import SwiftUI
import UIKit
import ActivityKit
@testable import RTDLiveMap

// The Lock Screen card of "Will I make my connection?": when it starts, is replaced and ends, that it says the same words as
// the card in the app, that it never keeps a yes once nothing updates it, what happens to a card left from an earlier run, and
// what one look at the relay's light feed means for it. Plain values and made-up times: no Lock Screen, no network.
@MainActor
final class ConnectionActivityTests: XCTestCase {
    private let t0 = 1_800_000_000.0
    private var date: Date { Date(timeIntervalSince1970: t0) }

    private func pair(arrive: Double? = nil, leave: Double? = nil, walk: Double = 42, gate: String = "", rail: Bool = false,
                      mine: String = "100", theirs: String = "200") -> ConnectionPair {
        var made = ConnectionFixture.pair(arrive: arrive ?? t0 + 300, leave: leave ?? t0 + 600, walk: walk, gate: gate, rail: rail)
        made.mine.trip = mine
        made.theirs.trip = theirs
        return made
    }

    private func info(_ made: ConnectionPair) -> ConnectionInfo {
        ConnectionInfo(mineTrip: made.mine.trip, theirsTrip: made.theirs.trip, mineRoute: made.mine.route, mineFill: "00A0DD",
                       mineInk: "FFFFFF", mineRail: made.mine.rail, theirsRoute: made.theirs.route, theirsFill: "D2232A", theirsInk: "FFFFFF",
                       theirsRail: false, stopName: made.at.stopName, gate: made.to.gate, walk: made.walk)
    }

    private func coming(_ made: ConnectionPair, reported: Double? = nil) -> ConnectionActivityState {
        ConnectionActivityState(ConnectionActivityPolicy.pickedNow(made), reportedAt: Date(timeIntervalSince1970: reported ?? t0))
    }

    // MARK: Starting, replacing, ending

    func testTheCardStartsOncePerPairAndIsUpdatedOnlyWhenSomethingChanged() {
        let made = pair()
        var plan = ConnectionCardPlan()
        let first = coming(made)
        XCTAssertEqual(plan.step(key: info(made).key, state: first), [.start(first)])
        XCTAssertEqual(plan.step(key: info(made).key, state: first), [], "the same answer: nothing")
        XCTAssertEqual(plan.step(key: info(made).key, state: coming(made, reported: t0 + 10)), [], "a report a few seconds newer: nothing")
        let later = coming(made, reported: t0 + 50)
        XCTAssertEqual(plan.step(key: info(made).key, state: later), [.update(later)], "a good deal newer: the stale date moves on")
        var changed = later
        changed.leave += 60
        XCTAssertEqual(plan.step(key: info(made).key, state: changed), [.update(changed)], "a new time: at once")
    }

    func testNoCardStartsWithoutAnAnswerOrForABusThatHasGone() {
        let made = pair()
        var plan = ConnectionCardPlan()
        XCTAssertEqual(plan.step(key: info(made).key, state: nil), [])
        var waiting = coming(made)
        waiting.state = .waiting
        XCTAssertEqual(plan.step(key: info(made).key, state: waiting), [])
        var gone = coming(made)
        gone.state = .left
        XCTAssertEqual(plan.step(key: info(made).key, state: gone), [], "the other bus has left: nothing to show")
        var unreported = coming(made)
        unreported.reportedAt = nil
        XCTAssertEqual(plan.step(key: info(made).key, state: unreported), [], "no answer from the relay yet")
    }

    func testAnotherPairReplacesTheCardAndThereIsNeverMoreThanOne() {
        let first = pair()
        let second = pair(theirs: "300")
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(first).key, state: coming(first))
        let next = coming(second)
        XCTAssertEqual(plan.step(key: info(second).key, state: next), [.end, .start(next)])
        XCTAssertEqual(plan.up, info(second).key)
        XCTAssertEqual(plan.step(key: info(second).key, state: next), [])
    }

    func testATrainThatMovesOnToANewTripIsAnotherPair() {
        let before = pair(mine: "T-1")
        let after = pair(mine: "T-2")
        XCTAssertNotEqual(info(before).key, info(after).key, "the pair is its two trips, not the train's number")
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(before).key, state: coming(before))
        let state = coming(after)
        XCTAssertEqual(plan.step(key: info(after).key, state: state), [.end, .start(state)])
    }

    func testClosingOrChangingTheConnectionEndsTheCardAtOnce() {
        let made = pair()
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(made).key, state: coming(made))
        XCTAssertEqual(plan.step(key: nil, state: nil), [.end])
        XCTAssertEqual(plan.step(key: nil, state: nil), [], "nothing left to end")
        // The same two buses picked again start a card again: closing forgets everything about the pair.
        let state = coming(made)
        XCTAssertEqual(plan.step(key: info(made).key, state: state), [.start(state)])
    }

    func testTheOtherBusHavingLeftGivesOneLastUpdateAndTheCardIsNotStartedAgain() {
        let made = pair()
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(made).key, state: coming(made))
        var gone = coming(made, reported: t0 + 5)
        gone.state = .left
        XCTAssertEqual(plan.step(key: info(made).key, state: gone), [.endLeft(gone)])
        XCTAssertEqual(plan.step(key: info(made).key, state: gone), [])
        XCTAssertEqual(plan.step(key: info(made).key, state: coming(made, reported: t0 + 9)), [], "an answer that comes late does not bring it back")
        XCTAssertEqual(ConnectionCardPlan.removalDelay, 120, "iOS removes it about two minutes later")
        XCTAssertEqual(gone.staleDate, nil, "the last update never ages into something else")
    }

    func testACardTheRiderSwipedAwayIsNotStartedAgainForThatPair() {
        let made = pair()
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(made).key, state: coming(made))
        plan.swiped()
        XCTAssertEqual(plan.step(key: info(made).key, state: coming(made, reported: t0 + 3)), [], "following goes on in the app, the card does not")
        XCTAssertEqual(plan.step(key: info(made).key, state: coming(made, reported: t0 + 99)), [])
        let other = pair(theirs: "300")
        let state = coming(other)
        XCTAssertEqual(plan.step(key: info(other).key, state: state), [.start(state)], "another pair gets a card")
    }

    func testACardThatCouldNotStartIsNotTriedOverAndOver() {
        let made = pair()
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(made).key, state: coming(made))
        plan.startFailed()
        XCTAssertEqual(plan.step(key: info(made).key, state: coming(made, reported: t0 + 4)), [])
    }

    func testACardTheAppEndedForIOSComesBackWhenTheAppDoes() {
        let made = pair()
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(made).key, state: coming(made))
        plan.handedOff()
        let state = coming(made, reported: t0 + 600)
        XCTAssertEqual(plan.step(key: info(made).key, state: state), [.start(state)], "the rider did not stop following")
    }

    // MARK: "You're there": the minutes the other bus has left are plain text

    private func there(leaving seconds: Double = 400) -> ConnectionNow {
        ConnectionNow(state: .there, who: nil, arrive: t0 - 20, leave: t0 + seconds, spare: 378, wait: nil)
    }

    func testYoureThereIsSentAgainWhenTheMinutesItSaysChangeAndNotBefore() {
        let made = pair(arrive: t0 - 20, leave: t0 + 400)
        let key = info(made).key
        func state(reported: Double) -> ConnectionActivityState {
            ConnectionActivityState(there(), reportedAt: Date(timeIntervalSince1970: reported))
        }
        var plan = ConnectionCardPlan()
        let first = state(reported: t0)
        XCTAssertEqual(plan.step(key: key, state: first, at: date), [.start(first)])
        XCTAssertEqual(first.waitMinutes(at: date), 6, "400 seconds: 6 min")
        XCTAssertEqual(plan.step(key: key, state: state(reported: t0 + 30), at: date.addingTimeInterval(30)), [],
                       "370 seconds left: still 6 min, and the report is not much newer")
        XCTAssertEqual(first.waitMinutes(at: date.addingTimeInterval(40)), 6, "360 seconds is still 6 min")
        let newer = state(reported: t0 + 30)
        XCTAssertEqual(plan.step(key: key, state: newer, at: date.addingTimeInterval(41)), [.update(newer)],
                       "359 seconds: the card would now say 5 min, so it is sent although the report is the same")
        XCTAssertEqual(plan.step(key: key, state: newer, at: date.addingTimeInterval(60)), [], "5 min is what the card says")
        XCTAssertEqual(plan.step(key: key, state: newer, at: date.addingTimeInterval(101)), [.update(newer)], "299 seconds: 4 min")
        XCTAssertNil(ConnectionActivityState(ConnectionActivityPolicy.pickedNow(made), reportedAt: date).waitMinutes(at: date),
                     "only You're there has the line")
    }

    func testACardWhoseDrawingTimeIsNotKnownIsSentOnceWhenTheRiderIsThere() {
        let made = pair(arrive: t0 - 20, leave: t0 + 400)
        let state = ConnectionActivityState(there(), reportedAt: date)
        XCTAssertTrue(ConnectionCardPlan.worthSending(state, state, sentAt: nil, at: date))
        XCTAssertFalse(ConnectionCardPlan.worthSending(state, state, sentAt: date, at: date))
        var plan = ConnectionCardPlan()
        plan.adopted(key: info(made).key, state: state)
        XCTAssertEqual(plan.step(key: info(made).key, state: state, at: date), [.update(state)])
        XCTAssertEqual(plan.step(key: info(made).key, state: state, at: date), [])
    }

    // The app looks every couple of seconds while it is open and every 30 while the phone is locked. At every moment of the
    // wait the minutes the card shows (drawn when it was last sent) are never lower than the clock says and never more than
    // one higher.
    func testWhileUpdatesArriveTheMinutesAreNeverMoreThanOneTooHigh() {
        let made = pair(arrive: t0 - 20, leave: t0 + 400)
        let key = info(made).key
        for step in [2, 30] {
            var plan = ConnectionCardPlan()
            var shownState: ConnectionActivityState?
            var shownAt = date
            var sends = 0
            for second in stride(from: 0, through: 399, by: step) {
                // The clock moves one second at a time; the app looks every `step` seconds.
                for tick in second..<min(second + step, 400) {
                    let clock = date.addingTimeInterval(Double(tick))
                    if tick == second {
                        let state = ConnectionActivityState(there(), reportedAt: clock.addingTimeInterval(-3))
                        for action in plan.step(key: key, state: state, at: clock) {
                            switch action {
                            case .start(let sent), .update(let sent):
                                shownState = sent
                                shownAt = clock
                                sends += 1
                            default:
                                break
                            }
                        }
                    }
                    guard let drawn = shownState else { return XCTFail("no card was started") }
                    let card = ConnectionCardText.make(info: info(made), state: drawn, isStale: false, now: shownAt)
                    // "The 24 leaves in 6 min": the number of minutes is the last number (24 is the route).
                    // "The 24 is leaving now" has no minutes.
                    let read = card.sub.hasSuffix(" min") ? (card.sub.split(separator: " ").compactMap { Int($0) }.last ?? 0) : 0
                    let truth = Int(max(0, 400 - Double(tick)) / 60)
                    XCTAssertGreaterThanOrEqual(read, truth, "every \(step) s, second \(tick)")
                    XCTAssertLessThanOrEqual(read - truth, 1, "every \(step) s, second \(tick): the card says \(card.sub)")
                }
            }
            XCTAssertLessThan(sends, 40, "an update at each minute and now and then, not at every look")
        }
    }

    func testTheLeavesInLineIsGoneWhenTheCardSaysNotUpdated() {
        let made = pair(arrive: t0 - 20, leave: t0 + 400)
        let fresh = ConnectionActivityState(there(), reportedAt: date.addingTimeInterval(-5))
        let live = ConnectionCardText.make(info: info(made), state: fresh, isStale: false, now: date)
        XCTAssertEqual(live.word, "You're there")
        XCTAssertEqual(live.sub, "The 24 leaves in 6 min")
        let old = ConnectionActivityState(there(), reportedAt: date.addingTimeInterval(-121))
        let cards = [
            ("the system marked it old", ConnectionCardText.make(info: info(made), state: fresh, isStale: true, now: date)),
            ("the report is over two minutes old", ConnectionCardText.make(info: info(made), state: old, isStale: false, now: date)),
            ("the app ended it", ConnectionCardText.make(info: info(made), state: ConnectionActivityPolicy.handedOff(fresh), isStale: false, now: date))
        ]
        for (why, card) in cards {
            XCTAssertEqual(card.word, "Not updated", why)
            XCTAssertTrue(card.sub.hasPrefix("As of "), why)
            XCTAssertFalse(card.spoken.contains("leaves in"), "\(why): \(card.spoken)")
            XCTAssertFalse(card.sub.contains(" min"), why)
            XCTAssertFalse(card.current, why)
        }
    }

    // MARK: The state to show

    func testJustAfterThePickTheListsTimesAreTheAnswerButOnlyBeforeACardIsUp() {
        let made = pair()
        let waiting = ConnectionNow(state: .waiting, who: nil, arrive: made.arrive, leave: made.leave, spare: 258, wait: nil)
        let now = date
        let start = ConnectionActivityPolicy.state(now: waiting, pair: made, answeredAt: now.addingTimeInterval(-3), cardUp: false, at: now)
        XCTAssertEqual(start?.state, .coming)
        XCTAssertEqual(start?.arrive, made.arrive)
        XCTAssertNil(ConnectionActivityPolicy.state(now: waiting, pair: made, answeredAt: now.addingTimeInterval(-3), cardUp: true, at: now),
                     "a card that is up is never given a yes made from old times")
        XCTAssertNil(ConnectionActivityPolicy.state(now: waiting, pair: made, answeredAt: now.addingTimeInterval(-300), cardUp: false, at: now))
        XCTAssertNil(ConnectionActivityPolicy.state(now: waiting, pair: made, answeredAt: nil, cardUp: false, at: now))
    }

    // MARK: The words are the app's words

    func testEveryStateSaysWhatTheCardInTheAppSays() {
        let made = pair(gate: "Gate C")
        let cases: [(String, ConnectionNow)] = [
            ("plenty", ConnectionNow(state: .coming, who: nil, arrive: t0 + 300, leave: t0 + 720, spare: 378, wait: nil)),
            ("probably", ConnectionNow(state: .coming, who: nil, arrive: t0 + 300, leave: t0 + 420, spare: 78, wait: nil)),
            ("close", ConnectionNow(state: .coming, who: nil, arrive: t0 + 300, leave: t0 + 340, spare: 0, wait: nil)),
            ("miss", ConnectionNow(state: .coming, who: nil, arrive: t0 + 300, leave: t0 + 250, spare: -92, wait: nil)),
            ("there", ConnectionNow(state: .there, who: nil, arrive: t0 - 20, leave: t0 + 420, spare: 398, wait: 420)),
            ("leaving", ConnectionNow(state: .there, who: nil, arrive: t0 - 20, leave: t0 + 20, spare: 0, wait: 20)),
            ("left", ConnectionNow(state: .left, who: nil, arrive: t0 + 300, leave: t0 - 200, spare: -542, wait: nil)),
            ("mine skipped", ConnectionNow(state: .skipped, who: .mine, arrive: t0 + 300, leave: t0 + 600, spare: 258, wait: nil)),
            ("theirs skipped", ConnectionNow(state: .skipped, who: .theirs, arrive: t0 + 300, leave: t0 + 600, spare: 258, wait: nil)),
            ("mine unknown", ConnectionNow(state: .unknown, who: .mine, arrive: t0 + 300, leave: t0 + 600, spare: 258, wait: nil)),
            ("theirs unknown", ConnectionNow(state: .unknown, who: .theirs, arrive: t0 + 300, leave: t0 + 600, spare: 258, wait: nil))
        ]
        for (name, now) in cases {
            let app = ConnectionWords.watch(pair: made, now: now)
            // The wait in a minute count is read from the clock: put the clock where the app's number says it is.
            let at = now.state == .there ? Date(timeIntervalSince1970: now.leave - (now.wait ?? 0)) : date
            let state = ConnectionActivityState(now, reportedAt: at.addingTimeInterval(-10))
            let card = ConnectionCardText.make(info: info(made), state: state, isStale: false, now: at)
            XCTAssertEqual(card.word, app.word, name)
            XCTAssertEqual(card.sub, app.sub, name)
            XCTAssertEqual(card.tone, app.tone, name)
            XCTAssertEqual(card.legs.map(\.what), app.legs.map(\.what), name)
            XCTAssertEqual(card.legs.map(\.time), app.legs.map(\.time), name)
            XCTAssertEqual(card.legs.map(\.route), app.legs.map(\.route), name)
        }
    }

    func testTheTimeToSpareIsTheVerdictOfTheSameSpareTheAppUses() {
        let made = pair()
        for spare in [400.0, 180, 179, 60, 59, 0, -30, -31, -400] {
            let now = ConnectionNow(state: .coming, who: nil, arrive: t0 + 300, leave: t0 + 300 + made.walk + spare, spare: spare, wait: nil)
            let state = ConnectionActivityState(now, reportedAt: date.addingTimeInterval(-5))
            let card = ConnectionCardText.make(info: info(made), state: state, isStale: false, now: date)
            let verdict = Connection.verdictOf(spare)
            XCTAssertEqual(card.word, verdict.text, "spare \(spare)")
            XCTAssertEqual(card.sub, verdict.left, "spare \(spare)")
            XCTAssertEqual(card.tone, verdict.tone, "spare \(spare)")
        }
        XCTAssertEqual(ConnectionCardText.compactSpare(420), "7m")
        XCTAssertEqual(ConnectionCardText.compactSpare(30), "0m")
        XCTAssertEqual(ConnectionCardText.compactSpare(-100), "-2m")
    }

    // MARK: Never a yes on a card nobody updates

    func testOnceStaleTheCardNeverSaysYesAndShowsTheLastKnownTimes() {
        let made = pair()
        let good = ConnectionNow(state: .coming, who: nil, arrive: t0 + 300, leave: t0 + 720, spare: 378, wait: nil)
        let answered = date.addingTimeInterval(-200)
        let state = ConnectionActivityState(good, reportedAt: answered)
        XCTAssertEqual(state.staleDate, answered.addingTimeInterval(120), "two minutes after the relay's last answer")
        let old = ConnectionCardText.make(info: info(made), state: state, isStale: false, now: date)
        XCTAssertEqual(old.word, "Not updated")
        XCTAssertEqual(old.sub, "As of " + ConnectionSay.clock(answered.timeIntervalSince1970))
        XCTAssertEqual(old.legs.map(\.time), [ConnectionSay.clock(t0 + 300), ConnectionSay.clock(t0 + 720)], "the two last known times")
        XCTAssertFalse(old.current)
        XCTAssertFalse(old.spoken.lowercased().contains("make it"))

        // The system says it is old even though the clock does not.
        let fresh = ConnectionActivityState(good, reportedAt: date.addingTimeInterval(-5))
        XCTAssertEqual(ConnectionCardText.make(info: info(made), state: fresh, isStale: true, now: date).word, "Not updated")
        XCTAssertEqual(ConnectionCardText.make(info: info(made), state: fresh, isStale: false, now: date).word, "You should make it")

        // No report at all, and a card the app ended because nothing will update it.
        let unreported = ConnectionActivityState(good, reportedAt: nil)
        XCTAssertEqual(ConnectionCardText.make(info: info(made), state: unreported, isStale: false, now: date).word, "Not updated")
        let ended = ConnectionActivityPolicy.handedOff(fresh)
        XCTAssertTrue(ended.notUpdated)
        XCTAssertEqual(ConnectionCardText.make(info: info(made), state: ended, isStale: false, now: date).word, "Not updated",
                       "ended by the app: not the last answer, even a few seconds old")
        XCTAssertNil(ended.staleDate)
    }

    func testEveryStateOfAStaleCardSaysNotUpdatedExceptTheBusHavingLeft() {
        let made = pair()
        let answered = date.addingTimeInterval(-500)
        for state in [ConnectionNow.State.coming, .there, .skipped, .unknown, .waiting] {
            let now = ConnectionNow(state: state, who: .mine, arrive: t0 + 300, leave: t0 + 720, spare: 378, wait: 60)
            let card = ConnectionCardText.make(info: info(made), state: ConnectionActivityState(now, reportedAt: answered), isStale: true, now: date)
            XCTAssertEqual(card.word, "Not updated", "\(state)")
        }
        let left = ConnectionNow(state: .left, who: nil, arrive: t0 + 300, leave: t0 - 100, spare: -442, wait: nil)
        let card = ConnectionCardText.make(info: info(made), state: ConnectionActivityState(left, reportedAt: answered), isStale: true, now: date)
        XCTAssertEqual(card.word, "The 24 has left", "a bus that has gone stays gone")
        XCTAssertTrue(card.legs.isEmpty)
    }

    // MARK: When the app can no longer update it

    func testTheCardIsRemovedTwoMinutesAfterTheOtherBusLeavesAndNeverLaterThanIOSAllows() {
        let made = pair(arrive: t0 + 300, leave: t0 + 600)
        let state = coming(made)
        XCTAssertEqual(ConnectionActivityPolicy.removal(for: state, now: date), .at(Date(timeIntervalSince1970: t0 + 720)))
        XCTAssertEqual(ConnectionActivityPolicy.removal(for: state, now: Date(timeIntervalSince1970: t0 + 721)), .immediately)
        let far = coming(pair(arrive: t0 + 300, leave: t0 + 10 * 3600))
        XCTAssertEqual(ConnectionActivityPolicy.removal(for: far, now: date), .at(date.addingTimeInterval(RideActivityFeed.dismissalWindow)))
    }

    // MARK: A card left from an earlier run

    func testARelaunchKeepsTheOneCardForThePairAndEndsEveryOtherSoThereAreNeverTwo() {
        let key = info(pair()).key
        let memory = ConnectionCardMemory()
        let one = ConnectionFound(id: "a", key: key, live: true)
        let twin = ConnectionFound(id: "b", key: key, live: true)
        let other = ConnectionFound(id: "c", key: "x|y", live: true)
        let done = ConnectionFound(id: "d", key: key, live: false)
        let kept = ConnectionActivityPolicy.adopt(key: key, found: [one, twin, other, done], vehicleCardUp: false, memory: memory, now: date)
        XCTAssertEqual(kept, ConnectionAdoption(keep: "a", end: ["b", "c", "d"], dismiss: false))
        let none = ConnectionActivityPolicy.adopt(key: nil, found: [one, other], vehicleCardUp: false, memory: memory, now: date)
        XCTAssertEqual(none, ConnectionAdoption(keep: nil, end: ["a", "c"], dismiss: false), "nothing followed: no card")
        let vehicle = ConnectionActivityPolicy.adopt(key: key, found: [one], vehicleCardUp: true, memory: memory, now: date)
        XCTAssertEqual(vehicle, ConnectionAdoption(keep: nil, end: ["a"], dismiss: true), "one card at a time: the vehicle's stays")
    }

    func testACardEndedForIOSIsReplacedUnlessTheRiderSwipedItAwayFirst() {
        let key = info(pair()).key
        var memory = ConnectionCardMemory()
        memory.handoffKey = key
        memory.handoffRemoval = date.addingTimeInterval(300)
        let swiped = ConnectionActivityPolicy.adopt(key: key, found: [], vehicleCardUp: false, memory: memory, now: date)
        XCTAssertTrue(swiped.dismiss, "it was to stay for five minutes more and it is gone")
        let still = ConnectionFound(id: "a", key: key, live: false)
        let shown = ConnectionActivityPolicy.adopt(key: key, found: [still], vehicleCardUp: false, memory: memory, now: date)
        XCTAssertFalse(shown.dismiss)
        XCTAssertEqual(shown.end, ["a"], "the new card replaces it")
        let late = ConnectionActivityPolicy.adopt(key: key, found: [], vehicleCardUp: false, memory: memory, now: date.addingTimeInterval(600))
        XCTAssertFalse(late.dismiss, "iOS removed it at its time")
    }

    func testWhatThePhoneKeepsAboutTheCardIsOnlyWhichPairWasSwipedOrFinished() throws {
        let name = "connection-card-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { defaults.removePersistentDomain(forName: name) }
        XCTAssertEqual(ConnectionCardMemory.load(defaults), ConnectionCardMemory())
        var memory = ConnectionCardMemory()
        memory.dismissed = "100|200"
        memory.save(to: defaults)
        XCTAssertEqual(ConnectionCardMemory.load(defaults).dismissed, "100|200")
        ConnectionCardMemory().save(to: defaults)
        XCTAssertNil(defaults.data(forKey: ConnectionCardMemory.key), "nothing to keep: nothing kept")
    }

    // MARK: Looking while the phone is locked

    private func answer(at: Double, feed: Double? = nil, _ stops: [String: [(String, Double, String)]]) -> CardFeed.Answer {
        var result: [String: CardFeed.Answer.Stop] = [:]
        for (id, rows) in stops { result[id] = CardFeed.Answer.Stop(times: rows.map { (trip: $0.0, seconds: $0.1, route: $0.2) }, skipped: []) }
        return CardFeed.Answer(at: at, feed: feed ?? at - 5, stops: result)
    }

    func testAFreshAnswerIsShownWithTheTimesAsTheyAreNow() {
        let made = pair(arrive: t0 + 300, leave: t0 + 600)
        let result = ConnectionActivityPolicy.afterPoll(pair: made, answer: answer(at: t0, ["b": [("100", t0 + 330, "15")], "902": [("200", t0 + 640, "24")]]), now: date)
        guard case .push(let next, let state) = result else { return XCTFail("a fresh answer is shown, not \(result)") }
        XCTAssertEqual(state.state, .coming)
        XCTAssertEqual(state.arrive, t0 + 330)
        XCTAssertEqual(state.leave, t0 + 640)
        XCTAssertEqual(next.arrive, t0 + 330, "the next look starts from these times")
        XCTAssertEqual(state.reportedAt, date, "the stale date counts from the relay's answer")
        XCTAssertEqual(ConnectionCardText.make(info: info(next), state: state, isStale: false, now: date).word, "You should make it")
    }

    func testAnOldAnswerAndNoAnswerSayNothingNewSoTheCardAgesIntoNotUpdated() {
        let made = pair()
        let old = answer(at: t0 - 300, feed: t0 - 305, ["b": [("100", t0 + 300, "15")], "902": [("200", t0 + 600, "24")]])
        XCTAssertEqual(ConnectionActivityPolicy.afterPoll(pair: made, answer: old, now: date), .wait)
        XCTAssertEqual(ConnectionActivityPolicy.afterPoll(pair: made, answer: nil, now: date), .wait)
        let feedOld = answer(at: t0, feed: t0 - 600, ["b": [("100", t0 + 300, "15")], "902": [("200", t0 + 600, "24")]])
        XCTAssertEqual(ConnectionActivityPolicy.afterPoll(pair: made, answer: feedOld, now: date), .wait, "RTD's own feed is old")
        // And the card those leave behind says so by itself.
        let state = ConnectionActivityState(ConnectionActivityPolicy.pickedNow(made), reportedAt: date.addingTimeInterval(-130))
        XCTAssertEqual(ConnectionCardText.make(info: info(made), state: state, isStale: false, now: date).word, "Not updated")
    }

    // MARK: "Not updated", sent by the app itself
    // iOS is meant to redraw a card when its stale date comes, and on the simulator it did not. So while the app runs it says
    // "Not updated" itself: once, when the last answer is more than two minutes old, and the normal card comes back with the
    // next fresh answer.

    private func shown(_ actions: [ConnectionCardAction]) -> ConnectionActivityState? {
        guard actions.count == 1, case .update(let state) = actions[0] else { return nil }
        return state
    }

    func testWhenNothingAnswersTheCardIsSentOnceAsNotUpdatedWhenTheLastAnswerIsMoreThanTwoMinutesOld() throws {
        let made = pair()
        var plan = ConnectionCardPlan()
        let first = coming(made)
        XCTAssertEqual(plan.step(key: info(made).key, state: first, at: date), [.start(first)])
        XCTAssertEqual(plan.silent(at: date.addingTimeInterval(60)), [], "a minute without an answer: the card is still true")
        XCTAssertEqual(plan.silent(at: date.addingTimeInterval(120)), [], "exactly two minutes is still within the limit")
        let sent = try XCTUnwrap(shown(plan.silent(at: date.addingTimeInterval(121))), "more than two minutes: one update")
        XCTAssertTrue(sent.notUpdated)
        XCTAssertEqual(sent.reportedAt, date, "as of the last answer, which is when the times were true")
        XCTAssertEqual(sent.arrive, first.arrive, "the last known times stay")
        XCTAssertEqual(sent.leave, first.leave)
        XCTAssertNil(sent.staleDate, "nothing left to go old")
        XCTAssertEqual(plan.silent(at: date.addingTimeInterval(130)), [], "it is said once")
        XCTAssertEqual(plan.silent(at: date.addingTimeInterval(900)), [], "and not again")
        let card = ConnectionCardText.make(info: info(made), state: sent, isStale: false, now: date.addingTimeInterval(121))
        XCTAssertEqual(card.word, "Not updated")
    }

    func testTheAppOpenWithNoAnswerSaysItThroughTheSameStep() {
        let made = pair()
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(made).key, state: coming(made), at: date)
        // The app's own card has no answer to give (the model is waiting): `state` is nil while a card is up.
        let waiting = ConnectionNow(state: .waiting, who: nil, arrive: made.arrive, leave: made.leave, spare: 0, wait: nil)
        XCTAssertNil(ConnectionActivityPolicy.state(now: waiting, pair: made, answeredAt: date, cardUp: true, at: date.addingTimeInterval(125)))
        XCTAssertEqual(plan.step(key: info(made).key, state: nil, at: date.addingTimeInterval(100)), [])
        let sent = shown(plan.step(key: info(made).key, state: nil, at: date.addingTimeInterval(125)))
        XCTAssertEqual(sent?.notUpdated, true)
        XCTAssertEqual(sent?.reportedAt, date)
        XCTAssertEqual(plan.step(key: info(made).key, state: nil, at: date.addingTimeInterval(127)), [], "the app looks every two seconds: once")
        XCTAssertEqual(plan.up, info(made).key, "the card stays up")
    }

    func testNothingIsSaidWhenThereIsNoCardOrTheOtherBusHasGoneOrTheCardAlreadySaysSo() {
        let made = pair()
        var empty = ConnectionCardPlan()
        XCTAssertEqual(empty.silent(at: date.addingTimeInterval(900)), [], "no card up")
        XCTAssertEqual(empty.step(key: info(made).key, state: nil, at: date.addingTimeInterval(900)), [])
        let long = date.addingTimeInterval(-900)
        var gone = coming(made)
        gone.state = .left
        XCTAssertNil(ConnectionActivityPolicy.notUpdated(card: gone, answeredAt: long, now: date), "the other bus having left does not age")
        XCTAssertNil(ConnectionActivityPolicy.notUpdated(card: nil, answeredAt: long, now: date))
        XCTAssertNil(ConnectionActivityPolicy.notUpdated(card: ConnectionActivityPolicy.handedOff(coming(made)), answeredAt: long, now: date))
        XCTAssertNotNil(ConnectionActivityPolicy.notUpdated(card: coming(made, reported: t0 - 900), answeredAt: nil, now: date), "an old report alone is enough")
    }

    func testAnOldAnswerOrAFailedRequestAfterAGoodOneEndsInNotUpdatedAsOfTheGoodOne() throws {
        let made = pair()
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(made).key, state: coming(made), at: date)
        // One look at 2 minutes 5 seconds, answered with something the relay itself calls old: nothing true to say.
        let later = date.addingTimeInterval(125)
        let old = answer(at: t0 - 10, ["b": [("100", t0 + 300, "15")], "902": [("200", t0 + 600, "24")]])
        XCTAssertEqual(ConnectionActivityPolicy.afterPoll(pair: made, answer: old, now: later), .wait)
        let sent = try XCTUnwrap(shown(plan.silent(at: later)))
        XCTAssertTrue(sent.notUpdated)
        XCTAssertEqual(sent.reportedAt, date, "as of the last good answer, not of the old one")
        // The same for a request that failed, or never answered.
        var other = ConnectionCardPlan()
        _ = other.step(key: info(made).key, state: coming(made), at: date)
        XCTAssertEqual(ConnectionActivityPolicy.afterPoll(pair: made, answer: nil, now: later), .wait)
        XCTAssertEqual(other.silent(at: date.addingTimeInterval(100)), [], "not yet two minutes")
        XCTAssertNotNil(shown(other.silent(at: later)))
        XCTAssertEqual(other.silent(at: later.addingTimeInterval(30)), [], "failing again says nothing more")
    }

    func testAFreshAnswerAfterNotUpdatedPutsTheNormalCardBackAndTheClockStartsAgain() throws {
        let made = pair()
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(made).key, state: coming(made), at: date)
        _ = plan.silent(at: date.addingTimeInterval(130))
        // A fresh answer found while locked, with the same times: it is still a change, because the card said "Not updated".
        let freshAt = date.addingTimeInterval(200)
        let fresh = coming(made, reported: t0 + 200)
        let back = try XCTUnwrap(shown(plan.heard(fresh, at: freshAt)))
        XCTAssertFalse(back.notUpdated)
        XCTAssertEqual(back.reportedAt, freshAt)
        XCTAssertEqual(back.staleDate, freshAt.addingTimeInterval(120))
        XCTAssertEqual(plan.silent(at: date.addingTimeInterval(310)), [], "two minutes of new answer: nothing yet")
        let again = try XCTUnwrap(shown(plan.silent(at: date.addingTimeInterval(321))))
        XCTAssertTrue(again.notUpdated, "then, with the answers stopped again, it says so again")
        XCTAssertEqual(again.reportedAt, freshAt, "as of the new last answer")
        // The same through the app's own step (the app open).
        var open = ConnectionCardPlan()
        _ = open.step(key: info(made).key, state: coming(made), at: date)
        _ = open.step(key: info(made).key, state: nil, at: date.addingTimeInterval(130))
        let step = try XCTUnwrap(shown(open.step(key: info(made).key, state: fresh, at: freshAt)))
        XCTAssertFalse(step.notUpdated)
    }

    func testAnAnswerThatIsNotWorthSendingStillCountsAsTheLastAnswer() throws {
        let made = pair()
        var plan = ConnectionCardPlan()
        _ = plan.step(key: info(made).key, state: coming(made), at: date)
        // The same times 30 seconds later: not sent again, but the relay did answer then.
        XCTAssertEqual(plan.heard(coming(made, reported: t0 + 30), at: date.addingTimeInterval(30)), [])
        XCTAssertEqual(plan.answeredAt, date.addingTimeInterval(30))
        XCTAssertEqual(plan.silent(at: date.addingTimeInterval(121)), [], "the last answer is only 91 seconds old")
        let sent = try XCTUnwrap(shown(plan.silent(at: date.addingTimeInterval(151))))
        XCTAssertEqual(sent.reportedAt, date.addingTimeInterval(30), "as of the answer that was really the last")
    }

    func testTheAppLooksOftenEnoughThatNotUpdatedIsSaidWithinHalfAMinuteOfTheAnswerGoingOld() {
        let beat = ConnectionBackground.beatSeconds
        XCTAssertLessThanOrEqual(beat, 15)
        XCTAssertLessThan(ConnectionBackground.lookLimit, 30, "a request that hangs is given up before it can hold this up")
        // Whatever the network does (nothing, an old answer, a failure, a request that never ends), the app looks at the clock
        // every `beat` seconds and never waits for a request: the first look after two minutes says it.
        for offset in stride(from: 0.0, to: beat, by: 1) {
            var plan = ConnectionCardPlan()
            let made = pair()
            _ = plan.step(key: info(made).key, state: coming(made), at: date)
            var said: Double?
            var second = offset
            while second <= 400, said == nil {
                if !plan.silent(at: date.addingTimeInterval(second)).isEmpty { said = second }
                second += beat
            }
            guard let said else { return XCTFail("never said") }
            XCTAssertGreaterThan(said, 120)
            XCTAssertLessThanOrEqual(said, 120 + beat, "within one look of the answer going old")
        }
    }

    func testTheOtherBusHavingGoneEndsTheCardWithTheLastUpdate() {
        let made = pair(arrive: t0 + 300, leave: t0 - 200)
        let result = ConnectionActivityPolicy.afterPoll(pair: made, answer: answer(at: t0, ["b": [("100", t0 + 300, "15")], "902": []]), now: date)
        guard case .left(let state) = result else { return XCTFail("the other bus has left, not \(result)") }
        XCTAssertEqual(state.state, .left)
        XCTAssertEqual(ConnectionCardText.make(info: info(made), state: state, isStale: false, now: date).word, "The 24 has left")
    }

    func testATrainThatMovedToANewTripIsNeverCalledAYes() {
        let made = pair(arrive: t0 + 300, leave: t0 + 600, rail: true, mine: "T-1")
        // The relay now lists the train under its new trip: the one the pair holds has no time.
        let result = ConnectionActivityPolicy.afterPoll(pair: made, answer: answer(at: t0, ["b": [("T-2", t0 + 310, "15")], "902": [("200", t0 + 600, "24")]]), now: date)
        guard case .push(_, let state) = result else { return XCTFail("an answer about something else is still an answer, not \(result)") }
        XCTAssertEqual(state.state, .unknown)
        XCTAssertEqual(state.who, .mine)
        let card = ConnectionCardText.make(info: info(made), state: state, isStale: false, now: date)
        XCTAssertEqual(card.word, "Can't tell right now")
        XCTAssertEqual(card.sub, "RTD gives no time for your train")
    }

    func testTheLightFeedIsAskedEveryThirtySecondsWhenEitherTimeIsWithinTenMinutesOtherwiseEveryMinute() {
        XCTAssertEqual(ConnectionActivityPolicy.pollInterval(pair: pair(arrive: t0 + 3000, leave: t0 + 3300), now: date), 60)
        XCTAssertEqual(ConnectionActivityPolicy.pollInterval(pair: pair(arrive: t0 + 3000, leave: t0 + 500), now: date), 30)
        XCTAssertEqual(ConnectionActivityPolicy.pollInterval(pair: pair(arrive: t0 + 590, leave: t0 + 3300), now: date), 30)
        XCTAssertEqual(ConnectionActivityPolicy.pollInterval(pair: pair(arrive: t0 + 601, leave: t0 + 3300), now: date), 60)
    }

    // MARK: Size, link

    func testTheAttributesAndTheStayUnderFourKilobytesEvenWithTheLongestNames() throws {
        let long = String(repeating: "Extraordinarily Long Boulevard ", count: 6)
        let wide = ConnectionInfo(mineTrip: String(repeating: "9", count: 40), theirsTrip: String(repeating: "8", count: 40), mineRoute: "FlatIron Flyer",
                                  mineFill: "ABCDEF", mineInk: "FFFFFF", mineRail: true, theirsRoute: "Denver Airport", theirsFill: "123456",
                                  theirsInk: "000000", theirsRail: true, stopName: RideWords.shorten(long, limit: RideWords.stopLimit),
                                  gate: RideWords.shorten(long, limit: 24), walk: 1234.5)
        let state = ConnectionActivityState(state: .unknown, who: .theirs, arrive: 1_800_000_000.123, leave: 1_800_000_999.456, reportedAt: date,
                                            notUpdated: true)
        let size = try JSONEncoder().encode(wide).count + JSONEncoder().encode(state).count
        XCTAssertLessThan(size, 4096)
        XCTAssertLessThan(size, 1024, "far from the limit")
    }

    func testTheLinkOpensTheTwoBusesAndNothingElseReadsItAsARide() throws {
        let url = try XCTUnwrap(ConnectionLink.url(mine: "100", theirs: "200"))
        let parsed = try XCTUnwrap(ConnectionLink.parse(url))
        XCTAssertEqual(parsed.mine, "100")
        XCTAssertEqual(parsed.theirs, "200")
        XCTAssertNil(RideLink.parse(url), "the rides layer ignores it")
        let ride = try XCTUnwrap(RideLink.url(vehicle: "6142", trip: "96142", stopSequence: nil))
        XCTAssertNil(ConnectionLink.parse(ride), "and this ignores a ride's")
        XCTAssertNil(ConnectionLink.parse(try XCTUnwrap(URL(string: "rtdlivemap://connection?mine=100"))))
    }

    // MARK: The model tells the card

    private final class FakeCards: ConnectionCards {
        var note: ((String?) -> Void)?
        var inputs: [ConnectionCardInput] = []
        var foreground: [Bool] = []
        var backgrounded = 0
        var vehicle = 0
        var offer: ((Bool) -> Void)?
        var shown = 0
        func sync(_ input: ConnectionCardInput) { inputs.append(input) }
        func setForeground(_ on: Bool) { foreground.append(on) }
        func wentToBackground() { backgrounded += 1 }
        func vehicleCardStarted() { vehicle += 1 }
        func showCard() { shown += 1 }
    }

    private var live: LiveModel?        // the model holds these weakly
    private var browse: BrowseModel?

    private func modelWithCards() throws -> (ConnectionModel, FakeCards) {
        let name = "connection-card-model-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { defaults.removePersistentDomain(forName: name) }
        let connection = ConnectionModel(store: ConnectionStore(defaults: defaults))
        let world = LiveModel.example()
        let site = SiteData()
        site.stops = .ready(SampleConnection.stopsFile())
        site.near = .ready(SampleConnection.near())
        let fake = FakeCards()
        connection.useCards(fake)
        let around = BrowseModel(live: world, site: site, store: defaults)
        live = world
        browse = around
        connection.attach(live: world, browse: around)
        return (connection, fake)
    }

    func testPickingThePairGivesTheCardItsPairAndClosingTakesItBack() throws {
        let (connection, cards) = try modelWithCards()
        let made = SampleConnection.pair("plenty")
        connection.sample = { ms in SampleConnection.message(ms, name: "plenty") }
        connection.startFollowing(made)
        let input = try XCTUnwrap(cards.inputs.last)
        XCTAssertEqual(input.pair, made)
        XCTAssertEqual(input.info?.mineTrip, made.mine.trip)
        XCTAssertEqual(input.info?.theirsTrip, made.theirs.trip)
        XCTAssertFalse(input.info?.theirsRoute.isEmpty ?? true)
        XCTAssertNotNil(input.answeredAt, "just picked from times the relay gave a moment ago")
        connection.close()
        XCTAssertNil(cards.inputs.last?.pair)
        XCTAssertNil(cards.inputs.last?.info)
    }

    func testTheAppGoingAwayAndComingBackAndAVehicleBeingFollowedReachTheCard() throws {
        let (connection, cards) = try modelWithCards()
        connection.setActive(true)
        connection.setActive(false)
        XCTAssertEqual(cards.foreground, [true, false])
        connection.wentToBackground()
        XCTAssertEqual(cards.backgrounded, 1)
        connection.vehicleCardStarted()
        XCTAssertEqual(cards.vehicle, 1)
        cards.note?("Live Activities are turned off for this app. You can turn them on in Settings.")
        XCTAssertEqual(connection.cardNote, "Live Activities are turned off for this app. You can turn them on in Settings.")
    }

    func testTheOfferReachesTheCardAndShowItAsksForItAndLooksAgainAtOnce() throws {
        let (connection, cards) = try modelWithCards()
        connection.startFollowing(SampleConnection.pair("plenty"))
        XCTAssertFalse(connection.cardOffer)
        cards.offer?(true)
        XCTAssertTrue(connection.cardOffer, "the line and the button")
        let before = cards.inputs.count
        connection.showOnLockScreen()
        XCTAssertEqual(cards.shown, 1)
        XCTAssertEqual(cards.inputs.count, before + 1, "the pair is looked at again at once: the card is started by that look")
        XCTAssertNotNil(cards.inputs.last?.pair)
    }

    func testOnANormalLaunchWithNothingKeptTheCardIsTold() throws {
        let (_, cards) = try modelWithCards()
        XCTAssertEqual(cards.inputs.count, 1, "what an earlier run left is settled when the app attaches")
        XCTAssertNil(cards.inputs.first?.pair)
        XCTAssertNil(cards.inputs.first?.info)
    }
}

// Which card may replace which: only a vehicle the rider follows by hand replaces the connection's card. A card the app starts
// for a usual trip, or that iOS starts at a set time, never does, and none is started or scheduled while a connection is followed.
@MainActor
final class AutomaticCardTests: XCTestCase {
    private func followed(vehicle: String) -> RideActivities.Followed {
        RideActivities.Followed(kind: vehicle.isEmpty ? .departure : .vehicle, vehicleId: vehicle, tripId: "T-1",
                                stopSequence: nil, place: vehicle.isEmpty ? "stop-7" : nil, routeLabel: "15", destination: "Union Station")
    }

    func testNoCardIsStartedOrScheduledByTheAppWhileAConnectionIsFollowed() {
        XCTAssertFalse(AutomaticCards.mayStart(connectionFollowed: true))
        XCTAssertFalse(AutomaticCards.maySchedule(connectionFollowed: true))
        XCTAssertTrue(AutomaticCards.mayStart(connectionFollowed: false))
        XCTAssertTrue(AutomaticCards.maySchedule(connectionFollowed: false))
    }

    func testOnlyAVehicleTheRiderFollowsByHandReplacesTheConnectionCard() {
        XCTAssertTrue(AutomaticCards.replacesConnection(followed: followed(vehicle: "bus-42")), "the rider's own choice")
        XCTAssertFalse(AutomaticCards.replacesConnection(followed: followed(vehicle: "")),
                       "a usual trip's card, or one iOS started at a set time, has no vehicle")
        XCTAssertFalse(AutomaticCards.replacesConnection(followed: nil))
        XCTAssertTrue(AutomaticCards.isAutomatic(followed(vehicle: "")))
        XCTAssertFalse(AutomaticCards.isAutomatic(followed(vehicle: "bus-42")))
    }
}

// A button wider than the card must wrap, not make the whole card wider than the screen (the largest text size).
@MainActor
final class ConnectionLayoutTests: XCTestCase {
    private final class Seen {
        var size = CGSize.zero
    }

    // Asks its one child how big it is when offered a phone's width.
    private struct Probe: Layout {
        let seen: Seen
        let width: CGFloat

        func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
            guard let view = subviews.first else { return .zero }
            let size = view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            seen.size = size
            return CGSize(width: width, height: max(size.height, 1))
        }

        func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
            subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
        }
    }

    private func measure<Content: View>(width: CGFloat, @ViewBuilder _ content: () -> Content) -> CGSize {
        let seen = Seen()
        let host = UIHostingController(rootView: Probe(seen: seen, width: width) { content() })
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        host.view.layoutIfNeeded()
        window.isHidden = true
        return seen.size
    }

    func testAButtonWiderThanTheRowWrapsInsteadOfWideningTheCard() {
        let long = measure(width: 300) {
            FlowLayout(spacing: 8) {
                Text("Next 20: 1:20 AM").font(.system(size: 60, weight: .semibold)).padding(.horizontal, 14)
                Text("Change").font(.system(size: 60, weight: .semibold)).padding(.horizontal, 14)
            }
        }
        XCTAssertLessThanOrEqual(long.width, 300.5, "never wider than the width it was offered, here \(long.width)")
        XCTAssertGreaterThan(long.height, 140, "the long label is on more than one line, here \(long.height)")
    }

    func testShortButtonsKeepTheirOwnWidthAndShareARow() {
        let short = measure(width: 300) {
            FlowLayout(spacing: 8) {
                Text("Show both").font(.subheadline).padding(.horizontal, 14)
                Text("Change").font(.subheadline).padding(.horizontal, 14)
            }
        }
        XCTAssertLessThan(short.width, 250, "not stretched to the row, here \(short.width)")
        XCTAssertLessThan(short.height, 40, "both on one line, here \(short.height)")
    }
}

// Picking a pair is a pick. A normal launch has no pair kept, and the first thing the rider then does is pick one: the card of
// a vehicle they follow by hand is replaced, a usual trip's card is replaced, and nothing an earlier run left behind
// (a swiped card, a finished pair) keeps the new pair's card from starting. The relaunch rules stay: a kept pair does not
// take the place of a vehicle's card the rider followed by hand, and a card that was swiped away stays away.
// The card is started when the app has ended the vehicle's card: that is the first thing it does, before it asks iOS for the
// Live Activity, so what is looked at here does not depend on the system's answer.
@MainActor
final class ConnectionPickTests: XCTestCase {
    private var live: LiveModel?        // the model holds these weakly
    private var browse: BrowseModel?
    private var cards: [ConnectionActivities] = []

    override func setUp() async throws {
        for old in Activity<ConnectionActivityAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
    }

    override func tearDown() async throws {
        for held in cards { held.sync(ConnectionCardInput(pair: nil, now: nil, answeredAt: nil, info: nil)) }
        cards = []
        for old in Activity<ConnectionActivityAttributes>.activities { await old.end(nil, dismissalPolicy: .immediate) }
    }

    // The vehicle's card as the app sees it: up or not, started by hand or by the app, and whether the connection ended it.
    private final class VehicleCard {
        var up: Bool
        var hand: Bool
        var ended = 0
        init(up: Bool, hand: Bool) {
            self.up = up
            self.hand = hand
        }
    }

    private func freshDefaults() throws -> UserDefaults {
        let name = "connection-pick-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { defaults.removePersistentDomain(forName: name) }
        return defaults
    }

    // A pair of its own for each test, so a card one test leaves is never taken for another's.
    private func pair() -> ConnectionPair {
        var made = SampleConnection.pair("plenty")
        made.mine.trip = "mine-\(UUID().uuidString)"
        made.theirs.trip = "theirs-\(UUID().uuidString)"
        return made
    }

    private func key(_ made: ConnectionPair) -> String { made.mine.trip + "|" + made.theirs.trip }

    private func remember(_ defaults: UserDefaults, dismissed: String? = nil, finished: String? = nil) {
        var memory = ConnectionCardMemory()
        memory.dismissed = dismissed
        memory.finished = finished
        memory.save(to: defaults)
    }

    // The app opens: the card, the model, and what an earlier run kept.
    private func launch(_ vehicle: VehicleCard, _ defaults: UserDefaults, kept: ConnectionPair? = nil,
                        diagnostics: Diagnostics? = nil) -> ConnectionModel {
        if let kept { ConnectionStore(defaults: defaults).save(kept) }
        let held = ConnectionActivities(location: RiderLocation(), diagnostics: diagnostics ?? Diagnostics(), defaults: defaults,
                                        vehicleCardUp: { vehicle.up }, handCardUp: { vehicle.up && vehicle.hand },
                                        endVehicleCard: { vehicle.ended += 1; vehicle.up = false },
                                        allowed: { true }, activitiesOn: { true }, feed: { _ in nil })
        cards.append(held)
        let connection = ConnectionModel(store: ConnectionStore(defaults: defaults))
        let world = LiveModel.example()
        let site = SiteData()
        site.stops = .ready(SampleConnection.stopsFile())
        site.near = .ready(SampleConnection.near())
        let around = BrowseModel(live: world, site: site, store: defaults)
        live = world
        browse = around
        connection.useCards(held)
        connection.attach(live: world, browse: around)
        return connection
    }

    func testAfterANormalLaunchAVehicleFollowedByHandIsReplacedByThePickedPair() throws {
        let vehicle = VehicleCard(up: false, hand: true)
        let connection = launch(vehicle, try freshDefaults())
        vehicle.up = true           // the rider follows a vehicle by hand
        connection.startFollowing(pair())
        XCTAssertEqual(vehicle.ended, 1, "picking a pair replaces the card of the vehicle followed by hand: the pair's card is started")
        XCTAssertFalse(vehicle.up)
    }

    func testAfterANormalLaunchAUsualTripsCardIsReplacedByThePickedPairToo() throws {
        let vehicle = VehicleCard(up: false, hand: false)
        let connection = launch(vehicle, try freshDefaults())
        vehicle.up = true           // the app started a card for a usual trip
        connection.startFollowing(pair())
        XCTAssertEqual(vehicle.ended, 1)
        XCTAssertFalse(vehicle.up)
    }

    func testACardSwipedAwayInAnEarlierRunDoesNotKeepOutTheSamePairPickedNow() throws {
        let defaults = try freshDefaults()
        let made = pair()
        remember(defaults, dismissed: key(made))       // swiped away last time; the phone kept nothing else
        let vehicle = VehicleCard(up: true, hand: false)
        let connection = launch(vehicle, defaults)
        connection.startFollowing(made)
        XCTAssertEqual(vehicle.ended, 1, "a pick is a pick: the card is started")
    }

    func testAPairThatFinishedInAnEarlierRunGetsItsCardWhenPickedAgain() throws {
        let defaults = try freshDefaults()
        let made = pair()
        remember(defaults, finished: key(made))        // its other bus left last time
        let vehicle = VehicleCard(up: true, hand: false)
        let connection = launch(vehicle, defaults)
        connection.startFollowing(made)
        XCTAssertEqual(vehicle.ended, 1, "a pick is a pick: the card is started")
    }

    func testARelaunchWithAKeptPairLeavesAVehicleFollowedByHandItsCard() throws {
        let kept = pair()
        let vehicle = VehicleCard(up: true, hand: true)     // its card outlived the relaunch: the rider's later choice
        _ = launch(vehicle, try freshDefaults(), kept: kept)
        XCTAssertEqual(vehicle.ended, 0)
        XCTAssertTrue(vehicle.up)
    }

    func testARelaunchWithAKeptPairDoesNotPutASwipedCardBack() throws {
        let defaults = try freshDefaults()
        let kept = pair()
        remember(defaults, dismissed: key(kept))
        let vehicle = VehicleCard(up: true, hand: false)
        _ = launch(vehicle, defaults, kept: kept)
        XCTAssertEqual(vehicle.ended, 0, "the card the rider swiped away stays away")
        XCTAssertTrue(vehicle.up)
    }

    func testAVehicleFollowedByHandBeforeTheFirstAnswerIsNotEndedByTheCardThatComesLater() throws {
        let kept = SampleConnection.pair("plenty")
        let vehicle = VehicleCard(up: false, hand: true)
        let connection = launch(vehicle, try freshDefaults(), kept: kept)     // no answer yet, so no card yet
        vehicle.up = true
        connection.vehicleCardStarted()                                        // the rider follows a vehicle by hand
        connection.sample = { ms in SampleConnection.message(ms, name: "plenty") }
        connection.tick()                                                      // the first answer
        XCTAssertNotEqual(connection.now?.state, .waiting, "there is an answer now")
        XCTAssertEqual(vehicle.ended, 0, "the vehicle's card stays")
        XCTAssertTrue(vehicle.up)
        XCTAssertTrue(connection.cardOffer, "the pair's card is not up, and the app's card says so")
    }

    func testASwipedAwayCardIsOfferedAndShowItPutsItUp() throws {
        let defaults = try freshDefaults()
        let kept = SampleConnection.pair("plenty")          // the sample's own answers are for these trips
        remember(defaults, dismissed: key(kept))
        let vehicle = VehicleCard(up: true, hand: false)    // a usual trip's card is up: the pair's card replaces it
        let diagnostics = Diagnostics()
        let connection = launch(vehicle, defaults, kept: kept, diagnostics: diagnostics)
        connection.sample = { ms in SampleConnection.message(ms, name: "plenty") }
        connection.tick()
        XCTAssertNotEqual(connection.now?.state, .waiting, "there is an answer")
        XCTAssertTrue(connection.cardOffer, "no card is up and one could be")
        XCTAssertEqual(vehicle.ended, 0)
        XCTAssertTrue(diagnostics.follows.contains { $0.contains("connection card: not started: it was swiped away") },
                      "the reason is in the Diagnostics: \(diagnostics.follows)")
        connection.showOnLockScreen()
        XCTAssertEqual(vehicle.ended, 1, "Show it starts the card, and the vehicle's makes way for it")
        XCTAssertTrue(diagnostics.follows.contains { $0.contains("connection card: you asked for it on your Lock Screen") })
    }

    func testTheReasonForNoCardIsOneLineAndNotOneEveryLook() throws {
        let diagnostics = Diagnostics()
        let kept = SampleConnection.pair("plenty")
        let vehicle = VehicleCard(up: true, hand: true)     // its card outlived the relaunch
        let connection = launch(vehicle, try freshDefaults(), kept: kept, diagnostics: diagnostics)
        connection.sample = { ms in SampleConnection.message(ms, name: "plenty") }
        connection.tick()
        connection.tick()
        connection.tick()
        let lines = diagnostics.follows.filter { $0.contains("connection card: not started: a vehicle you follow by hand") }
        XCTAssertEqual(lines.count, 1, "\(diagnostics.follows)")
    }

    // MARK: The rules of the offer and of the words

    private func state(_ kind: ConnectionNow.State = .coming, reported: Date? = Date()) -> ConnectionActivityState {
        ConnectionActivityState(state: kind, arrive: 1_800_000_300, leave: 1_800_000_600, reportedAt: reported)
    }

    func testTheCardIsOfferedOnlyWhenNoneIsUpAndOneCouldBe() {
        var plan = ConnectionCardPlan()
        let key = "a|b"
        XCTAssertTrue(plan.offers(key: key, state: state(), enabled: true), "nothing is up and there is something true to say")
        XCTAssertFalse(plan.offers(key: nil, state: state(), enabled: true), "nothing is followed")
        XCTAssertFalse(plan.offers(key: key, state: nil, enabled: true), "nothing true to say yet")
        XCTAssertFalse(plan.offers(key: key, state: state(.waiting), enabled: true))
        XCTAssertFalse(plan.offers(key: key, state: state(reported: nil), enabled: true))
        XCTAssertFalse(plan.offers(key: key, state: state(.left), enabled: true), "the other bus has left")
        XCTAssertFalse(plan.offers(key: key, state: state(), enabled: false), "Live Activities are off: a line says so instead")
        _ = plan.step(key: key, state: state())
        XCTAssertFalse(plan.offers(key: key, state: state(), enabled: true), "the card is up")
        plan.swiped()
        XCTAssertTrue(plan.offers(key: key, state: state(), enabled: true), "swiped away: offered")
        plan.dismissed = nil
        XCTAssertEqual(plan.step(key: key, state: state()).count, 1, "Show it: the card is started again")
        var over = ConnectionCardPlan()
        _ = over.step(key: key, state: state())
        _ = over.step(key: key, state: state(.left))
        XCTAssertFalse(over.offers(key: key, state: state(.left), enabled: true), "the bus has left: not offered")
    }

    func testEveryReasonForNoCardHasWords() {
        var plan = ConnectionCardPlan()
        let key = "a|b"
        XCTAssertNil(plan.whyNot(key: nil, state: nil, enabled: true, dismissedWhy: nil), "nothing followed")
        XCTAssertEqual(plan.whyNot(key: key, state: state(), enabled: false, dismissedWhy: nil), "Live Activities are turned off for this app")
        XCTAssertEqual(plan.whyNot(key: key, state: nil, enabled: true, dismissedWhy: nil), "no answer about the pair yet")
        XCTAssertNil(plan.whyNot(key: key, state: state(), enabled: true, dismissedWhy: nil), "the next look starts it")
        XCTAssertEqual(plan.whyNot(key: key, state: state(.left), enabled: true, dismissedWhy: nil), "the other bus has left")
        plan.dismissed = key
        XCTAssertEqual(plan.whyNot(key: key, state: state(), enabled: true, dismissedWhy: "you swiped it away"), "you swiped it away")
        XCTAssertEqual(plan.whyNot(key: key, state: state(), enabled: true, dismissedWhy: nil), "it was swiped away or replaced earlier")
        plan.dismissed = nil
        _ = plan.step(key: key, state: state())
        XCTAssertNil(plan.whyNot(key: key, state: state(), enabled: true, dismissedWhy: nil), "a card is up")
    }
}
