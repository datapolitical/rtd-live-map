import Foundation

// Keeping the live connection honest: what to confirm, when to ask for a repair on the same connection and when to
// start a new one. A port of the rules in public/relay.mjs (the page's own tests are test/relay-ack.test.mjs; the
// same scripted examples in shared/fixtures/rules.json run against both).
//
//  - After a state from this connection was applied (a snapshot or an update, not the HTTP snapshot, a tick, a trip
//    reply or junk) the page confirms it: {"type":"ack","v":2,"seq":N}.
//  - A missed update, an update that could not be applied or a tick with another number: the vehicles on screen stay and
//    the page asks for a repair on this same connection: {"type":"sync","v":2,"seq":N} (N null: "send me a whole
//    snapshot"). The repair arrives as a snapshot, or as a tick with the page's own number.
//  - No repair within five seconds, a relay that ignores these messages, a second repair needed straight after a
//    repair, or a problem before this connection delivered a snapshot: a new connection.
//  - Nothing here calls a picture fresh: an ack, a sync or a mismatching tick never reports "alive".

struct RelaySession: Equatable {
    enum Action: Equatable {
        case ack(Int)
        case sync(Int?)
        case reconnect
        case alive      // something arrived that shows the relay is delivering
    }

    static let syncWaitSeconds = 5.0

    private(set) var seq: Int?              // the revision of the state applied on this connection
    private(set) var socketBase = false     // this connection delivered a snapshot that was applied
    private(set) var repairing = false      // a sync is out and its answer awaited
    private(set) var repaired = false       // the last thing applied answered a sync; nothing ordinary since
    private(set) var syncCount = 0          // which sync is out: a timer left over from an earlier one does nothing
    var held = false                        // the first snapshot is old: kept, not drawn

    // A snapshot or an update was applied (and drawn, or deliberately held).
    mutating func applied(seq: Int, snapshot: Bool) -> [Action] {
        if repairing && !snapshot { return [] }       // a repair is awaited: nothing else is applied
        let answered = repairing
        self.seq = seq
        if snapshot { socketBase = true }
        repairing = false
        repaired = answered
        return (socketBase ? [.ack(seq)] : []) + [.alive]
    }

    // An update that does not follow the state: one was missed.
    mutating func gap() -> [Action] {
        if socketBase, let seq, requestSync(seq) { return syncActions }
        return fault()
    }

    // A message that cannot be applied or has a shape the app cannot read.
    mutating func malformed(snapshot: Bool) -> [Action] {
        if repairing && !snapshot { return [] }        // updates wait for the repair
        if !socketBase || repairing || held { return fault() }
        seq = nil
        guard requestSync(nil) else { return fault() }
        return syncActions
    }

    // A tick carries the relay's revision. The page's own number means nothing was missed; another means an update was.
    mutating func tick(_ number: Int?) -> [Action] {
        guard socketBase, let seq, let number else { return repairing ? [] : [.alive] }
        if number == seq {
            repaired = repairing
            repairing = false
            return [.alive]
        }
        if repairing { return [] }
        guard requestSync(seq) else { return fault() }
        return syncActions
    }

    // The five seconds passed. Returns a reconnect when this very repair is still awaited.
    mutating func repairTimedOut(_ count: Int) -> [Action] {
        guard repairing, count == syncCount else { return [] }
        return fault()
    }

    private var pendingSync: Int??

    private var syncActions: [Action] {
        if let sent = pendingSync { return [.sync(sent)] }
        return []
    }

    // Asked once: while the answer is awaited this says yes and sends nothing.
    private mutating func requestSync(_ seq: Int?) -> Bool {
        pendingSync = nil
        if repairing { return true }
        if repaired { return false }
        repairing = true
        syncCount += 1
        pendingSync = .some(seq)
        return true
    }

    private mutating func fault() -> [Action] {
        seq = nil
        repairing = false
        pendingSync = nil
        return [.reconnect]
    }
}
