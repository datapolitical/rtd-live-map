import XCTest

// Looks at the Live Activity the way iOS draws it on a locked iPhone, which is not how the app's own sample gallery draws
// it. The app (a Debug build) starts a real Live Activity from made-up data (DebugLockCard.swift); this test locks the
// simulator, wakes the Lock Screen and saves a screenshot of it. ios/lock-screen.sh then reads the screenshots and
// the activity archive the system keeps, and fails when the card is blank.
//
// Another test turns the screen off for minutes at a time, wakes it, and takes pictures of the card to compare its minutes
// with the clock: a phone in a pocket is exactly that case.
//
// Locking uses a private XCUIDevice call. That is fine here: this is test code, it never ships, and the app itself
// calls nothing private.
final class LockScreenUITests: XCTestCase {
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    // The time the card counts to, from the app's own words ("started later due 1767174000.5").
    private var due: Date?
    // The card's stale date, when the app says it ("started dead-ride stale 1767174130.0").
    private var stale: Date?

    private lazy var folder: String = {
        let path = ProcessInfo.processInfo.environment["LOCKCARD_OUT"] ?? NSTemporaryDirectory() + "lockcard"
        try? FileManager.default.createDirectory(atPath: path, withIntermediateDirectories: true)
        return path
    }()

    override func setUp() {
        // Keep going after a failed step: the later screenshots are what tell the story.
        continueAfterFailure = true
    }

    // MARK: Steps

    private func note(_ line: String) {
        let stamp = ISO8601DateFormatter().string(from: Date())
        let entry = "\(stamp) \(line)\n"
        let path = folder + "/steps.log"
        if let handle = FileHandle(forWritingAtPath: path) {
            handle.seekToEndOfFile()
            handle.write(Data(entry.utf8))
            try? handle.close()
        } else {
            try? entry.write(toFile: path, atomically: true, encoding: .utf8)
        }
    }

    private func save(_ name: String) {
        let before = Date()
        let shot = XCUIScreen.main.screenshot()
        let taken = Date(timeIntervalSince1970: (before.timeIntervalSince1970 + Date().timeIntervalSince1970) / 2)
        let path = folder + "/" + name + ".png"
        do {
            try shot.pngRepresentation.write(to: URL(fileURLWithPath: path))
            note("saved \(name).png")
            // What the clock says is left when the picture was taken: ios/lock-screen-check.py compares it with the card.
            if let due { note("shot \(name).png remaining \(String(format: "%.1f", due.timeIntervalSince(taken))) s") }
        } catch {
            note("could not save \(name).png: \(error)")
        }
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // iOS asks on the Lock Screen whether the app may keep showing Live Activities ("Allow", or "Do you want to continue
    // to allow ...?" with "Always Allow"). Say yes, so the question is not on top of the card in the screenshots.
    private func allowIfAsked() {
        let answers = springboard.buttons.matching(NSPredicate(format: "label IN {'Always Allow', 'Allow'}"))
        guard answers.count > 0 else { return }
        let button = answers.element(boundBy: 0)
        note("the Lock Screen asked about Live Activities: answering \(button.label)")
        save("prompt")
        // The button is on the screen, but while the card slides up the accessibility tree can say it has no hit point
        // ("Not hittable", seen once). So the tap goes to the middle of where the button is.
        let frame = button.frame
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: frame.midX, dy: frame.midY)).tap()
        sleep(2)
    }

    // The system keeps a drawn copy of each Live Activity (an "activity archive"; its file name carries the card's size).
    // Copies them next to the screenshots, with names that are safe to upload.
    private func copyArchives(_ label: String) {
        let environment = ProcessInfo.processInfo.environment
        guard let udid = environment["SIMULATOR_UDID"], let home = environment["SIMULATOR_HOST_HOME"] else {
            note("no simulator environment: cannot copy the activity archives")
            return
        }
        let root = home + "/Library/Developer/CoreSimulator/Devices/" + udid + "/data/Containers/Data/PluginKitPlugin"
        guard let walker = FileManager.default.enumerator(atPath: root) else {
            note("no folder \(root)")
            return
        }
        var count = 0
        for case let relative as String in walker where relative.hasSuffix(".activity-archive") {
            let leaf = relative.split(separator: "/").last.map(String.init) ?? relative
            let safe = String(leaf.map { character -> Character in
                if character == ":" { return "=" }
                return character.isLetter || character.isNumber || "._-=+".contains(character) ? character : "_"
            })
            let destination = folder + "/archive-\(label)-\(count)-" + safe
            try? FileManager.default.removeItem(atPath: destination)
            do {
                try FileManager.default.copyItem(atPath: root + "/" + relative, toPath: destination)
                note("copied archive \(leaf)")
            } catch {
                note("could not copy \(leaf): \(error)")
            }
            count += 1
        }
        if count == 0 { note("no activity archive found for \(label)") }
    }

    // Starts the app with a made-up ride and waits until it has asked iOS for the Live Activity.
    @discardableResult
    private func start(_ scenario: String, _ appearance: XCUIDevice.Appearance) -> XCUIApplication {
        XCUIDevice.shared.appearance = appearance
        let app = XCUIApplication()
        app.launchArguments = ["-LockCardScenario", scenario]
        app.launchEnvironment["LOCKCARD_OUT"] = folder      // the app writes ticks.log here
        app.launch()
        let status = app.staticTexts["lockcard.status"]
        XCTAssertTrue(status.waitForExistence(timeout: 30), "the check page did not open for \(scenario)")
        let started = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label BEGINSWITH 'started' OR label BEGINSWITH 'updated'"),
                                                object: status)
        XCTAssertEqual(XCTWaiter().wait(for: [started], timeout: 30), .completed,
                       "the Live Activity did not start for \(scenario): \(status.label)")
        note("\(scenario): \(status.label)")
        if let found = status.label.range(of: "due [0-9.]+", options: .regularExpression) {
            due = Date(timeIntervalSince1970: Double(status.label[found].dropFirst(4)) ?? 0)
        }
        stale = nil
        if let found = status.label.range(of: "stale [0-9.]+", options: .regularExpression) {
            stale = Date(timeIntervalSince1970: Double(status.label[found].dropFirst(6)) ?? 0)
        }
        return app
    }

    // True while the ride card is on the Lock Screen.
    private func cardIsUp() -> Bool {
        let pattern = ".*(Union Station|[0-9]+ min).*"
        return springboard.staticTexts.matching(NSPredicate(format: "label MATCHES %@", pattern)).firstMatch.exists
    }

    // Waits until a ride card of any kind is on the Lock Screen (the first card in a freshly started simulator can take a
    // while, and a picture taken before it is drawn says nothing about the card). Answers the Live Activities question too.
    // One look at the Lock Screen's elements can take half a minute on a busy runner (the dead-ride job once spent 31 seconds on
    // the first question, 12 on the second and 9 on the third), so the clock alone cannot end the wait: that run gave up after one
    // look, with the Live Activities question just drawn over the card (where the elements of the card are not in the tree), and the
    // picture taken a moment later showed the card. At least three looks are made, each one asking the question first, and the
    // question is answered before the card is looked for again.
    @discardableResult
    private func waitForAnyCard(_ seconds: TimeInterval) -> Bool {
        let pattern = ".*(Union Station|Extraordinarily|Colfax|[0-9]+ min|Scheduled|Last known|make it|be close|re there|has left|Not updated).*"
        let end = Date().addingTimeInterval(seconds)
        var looks = 0
        while true {
            allowIfAsked()
            looks += 1
            if springboard.staticTexts.matching(NSPredicate(format: "label MATCHES %@", pattern)).firstMatch.exists { return true }
            if looks >= 3 && Date() >= end { return false }
            sleep(2)
        }
    }

    // The words the accessibility tree gives for the card, to set beside what the picture shows. Read from one snapshot of the
    // tree: the card's texts change by themselves, and asking for them one at a time can find an element gone.
    private func cardWords() -> String {
        guard let tree = try? springboard.snapshot() else { return "(no snapshot of the Lock Screen)" }
        var labels: [String] = []
        func walk(_ item: XCUIElementSnapshot) {
            if item.elementType == .staticText, !item.label.isEmpty { labels.append(item.label) }
            for child in item.children { walk(child) }
        }
        walk(tree)
        let pattern = "[0-9]+ min|[0-9]:[0-9][0-9]|Union Station"
        return labels.filter { $0.range(of: pattern, options: .regularExpression) != nil }.joined(separator: " | ")
    }

    // Waits for the card to be on the Lock Screen (answering the Live Activities question if it comes first).
    @discardableResult
    private func waitForCard(_ seconds: TimeInterval) -> Bool {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            allowIfAsked()
            if cardIsUp() { return true }
            sleep(2)
        }
        return cardIsUp()
    }

    // The side button: puts a locked iPhone to sleep, or wakes it to the Lock Screen.
    private func pressLock() {
        let selector = NSSelectorFromString("pressLockButton")
        if XCUIDevice.shared.responds(to: selector) {
            _ = XCUIDevice.shared.perform(selector)
        } else {
            note("this XCUIDevice has no pressLockButton")
            XCTFail("this XCUIDevice has no pressLockButton")
        }
    }

    // A swipe up from the bottom edge opens the Lock Screen onto the app (no passcode on a simulator).
    private func unlock() {
        let from = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.99))
        let to = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
        from.press(forDuration: 0.1, thenDragTo: to)
        sleep(2)
    }

    // Lock, let the screen sleep, wake it to the Lock Screen, and save what is there.
    private func lockAndLook(_ name: String, settle: UInt32 = 3) {
        sleep(3)
        pressLock()
        sleep(settle)
        save(name + "-asleep")
        pressLock()
        sleep(3)
        allowIfAsked()
        if !waitForAnyCard(20) { note("no card on the Lock Screen after 20 seconds: \(name)") }
        save(name)
        copyArchives(name)
    }

    // MARK: Checks

    private func looks(at scenarios: [String], _ appearance: XCUIDevice.Appearance, _ label: String) {
        for scenario in scenarios {
            start(scenario, appearance)
            lockAndLook("\(label)-\(scenario)")
            if scenario == scenarios.first {
                try? springboard.debugDescription.write(toFile: folder + "/springboard-\(label)-\(scenario).txt", atomically: true,
                                                        encoding: .utf8)
            }
            unlock()
        }
    }

    private let states = ["short", "long", "late", "lastknown", "scheduled", "handedoff"]

    func testDark() { looks(at: states, .dark, "dark") }

    func testLight() { looks(at: states, .light, "light") }

    // The card of "Will I make my connection?": plenty of time, in doubt, the other bus has left, and "You're there".
    // And the pair picked after a vehicle was followed by hand: the vehicle's card gives way to the pair's.
    private let connectionStates = ["connection-plenty", "connection-doubt", "connection-left", "connection-there", "connection-followed"]

    func testConnectionDark() { looks(at: connectionStates, .dark, "dark") }

    func testConnectionLight() { looks(at: connectionStates, .light, "light") }

    // "Not updated", said by the app. The probe follows a made-up pair with the app's own code (ConnectionActivities) and a
    // relay feed that answers for 30 seconds and then never comes back. The screen goes off and nothing here touches the card:
    // when it is woken two minutes and a half later (the last answer was two minutes and a half ago at most) the card says "Not
    // updated" only if the app's code sent it. ticks.log says when the app did, and ios/lock-screen-check.py checks that line.
    private func silentFeed(_ appearance: XCUIDevice.Appearance, _ label: String) {
        let app = start("connection-silent", appearance)
        let began = Date()
        sleep(3)
        // The Lock Screen's question about Live Activities comes first and is answered, so it never covers the card.
        pressLock()
        sleep(3)
        pressLock()
        XCTAssertTrue(waitForAnyCard(40), "the card did not appear on the Lock Screen")
        save("\(label)-connection-silent-before")
        note("silent: first picture \(Int(Date().timeIntervalSince(began))) s after the card started")
        copyArchives("\(label)-silent-before")
        pressLock()          // asleep
        sleep(UInt32(max(1, Int(began.addingTimeInterval(205).timeIntervalSinceNow))))
        pressLock()          // awake on the Lock Screen
        sleep(3)
        allowIfAsked()
        _ = waitForAnyCard(20)
        save("\(label)-connection-silent-after")
        note("silent: second picture \(Int(Date().timeIntervalSince(began))) s after the card started")
        copyArchives("\(label)-silent-after")
        unlock()
        withExtendedLifetime(app) {}
    }

    func testConnectionNotUpdatedDark() { silentFeed(.dark, "dark") }

    func testConnectionNotUpdatedLight() { silentFeed(.light, "light") }

    // What iOS does with a card whose app has been closed: nothing will send it again, and its stale date is 130 seconds after
    // it started. The app is terminated (not just sent to the background), the screen goes off, and the Lock Screen is
    // photographed at about 1, 3, 5 and 8 minutes after the card started. steps.log says how long after the card started
    // and after its stale date each picture was taken; ios/lock-screen-check.py prints the words in each.
    //
    // This is five tests, not one. In two runs XCTest ended the one long test at about 300 seconds with "com.chrisfnicholson.RTDLiveMap
    // crashed in <external symbol>" (the app had been terminated by this test more than three minutes before), and a test that XCTest
    // ends that way does not go on, whatever continueAfterFailure says: the 5 and 8 minute pictures were never taken. XCTest runs the
    // tests of a class one after the other, in name order, in the same process, so each part is a test of its own and the
    // numbers in the names keep them in order: 1 closes the app and takes the 1 and 3 minute pictures; 2 and 4 put the screen to
    // sleep and, a little before each picture, ask XCTest one plain question, so that a message that has been waiting for the next
    // call lands in a test that has no picture to take; 3 and 5 take the 5 and 8 minute pictures. A crash still fails whichever
    // test it lands in, and ios/lock-screen.sh keeps whatever crash report the system wrote (the "evidence" folder).
    private static var dead: [String: (began: Date, stale: Date?)] = [:]

    private func deadStart(_ scenario: String, _ label: String) {
        let app = start(scenario, .dark)
        let began = Date()
        Self.dead[label] = (began, stale)
        sleep(3)
        pressLock()
        sleep(3)
        pressLock()
        XCTAssertTrue(waitForAnyCard(40), "the card did not appear on the Lock Screen")
        save("\(label)-0")
        app.terminate()
        note("\(label): the app was terminated \(Int(Date().timeIntervalSince(began))) s after the card started; "
             + "its stale date is \(Int(stale?.timeIntervalSince(began) ?? -1)) s after the start")
        for seconds in [60, 180] { deadLook(label, seconds) }
    }

    // The screen goes off (unless it already is), the time comes, the screen is woken and the Lock Screen is photographed.
    private func deadLook(_ label: String, _ seconds: Int, asleep: Bool = false) {
        guard let card = Self.dead[label] else {
            XCTFail("the first test of this check did not run: there is no time the card started")
            return
        }
        if !asleep { pressLock() }      // asleep
        let wait = Int(card.began.addingTimeInterval(Double(seconds)).timeIntervalSinceNow)
        if wait > 0 { sleep(UInt32(wait)) }
        pressLock()      // awake on the Lock Screen
        sleep(2)
        allowIfAsked()
        let name = "\(label)-\(seconds)"
        save(name)
        let since = Date().timeIntervalSince(card.began)
        note("dead picture \(name).png: \(Int(since)) s after the card started, \(Int(since - (card.stale?.timeIntervalSince(card.began) ?? 0))) s after its stale date")
    }

    // The screen goes off and stays off until `lead` seconds before the picture's time; then XCTest is asked one plain question.
    private func deadRest(_ label: String, before seconds: Int, lead: Int = 20) {
        guard let card = Self.dead[label] else {
            XCTFail("the first test of this check did not run: there is no time the card started")
            return
        }
        pressLock()      // asleep
        let wait = Int(card.began.addingTimeInterval(Double(seconds - lead)).timeIntervalSinceNow)
        if wait > 0 { sleep(UInt32(wait)) }
        note("\(label): the screen is off, \(Int(Date().timeIntervalSince(card.began))) s after the card started; asking XCTest a plain question")
        _ = springboard.state
        note("\(label): XCTest answered it")
    }

    func testDeadAppConnection1Start() { deadStart("connection-dead", "deadconn") }

    func testDeadAppConnection2Before300() { deadRest("deadconn", before: 300) }

    func testDeadAppConnection3At300() { deadLook("deadconn", 300, asleep: true) }

    func testDeadAppConnection4Before480() { deadRest("deadconn", before: 480) }

    func testDeadAppConnection5At480() {
        deadLook("deadconn", 480, asleep: true)
        unlock()
    }

    func testDeadAppRide1Start() { deadStart("dead-ride", "deadride") }

    func testDeadAppRide2Before300() { deadRest("deadride", before: 300) }

    func testDeadAppRide3At300() { deadLook("deadride", 300, asleep: true) }

    func testDeadAppRide4Before480() { deadRest("deadride", before: 480) }

    func testDeadAppRide5At480() {
        deadLook("deadride", 480, asleep: true)
        unlock()
    }

    // The screen goes off for a while and is woken, as a phone in a pocket is. Each look is a wake of the Lock Screen: one
    // picture about a second after waking, one a few seconds later, and the accessibility tree's words. steps.log gets
    // the minutes the clock says were left when each picture was taken; ios/lock-screen-check.py reads the minutes from
    // the picture and compares. The minutes are plain text, so the probe app (which keeps running with the screen off, as the
    // app does while it follows a vehicle) sends the card again whenever its minute changes; ticks.log says what it did.
    // The last look comes after the app sent an update (what it does whenever RTD sends a new answer).
    private let minutesScenario = "later"

    private func look(_ name: String) {
        sleep(1)
        save(name + "-a")
        sleep(5)
        save(name + "-b")
        note("words \(name): " + cardWords())
        copyArchives(name)
        allowIfAsked()
    }

    private func sleepThenLook(_ name: String, seconds: UInt32) {
        pressLock()          // asleep
        sleep(seconds)
        pressLock()          // awake on the Lock Screen
        look(name)
    }

    func testMinutesAfterScreenOff() {
        start(minutesScenario, .dark)
        sleep(3)
        // The Lock Screen's question about Live Activities comes first and is answered, so it never covers the card.
        pressLock()
        sleep(3)
        pressLock()
        XCTAssertTrue(waitForCard(40), "the card did not appear on the Lock Screen")
        look("awake")
        sleepThenLook("off45", seconds: 45)
        sleepThenLook("off150", seconds: 150)
        sleepThenLook("off150-again", seconds: 150)
        // The app sends an update, then the screen goes off again.
        unlock()
        start("update", .dark)
        sleep(3)
        sleepThenLook("update-off150", seconds: 150)
        unlock()
    }

    // The same card in the Dynamic Island: compact, then expanded by a long press.
    func testIsland() {
        let app = start("short", .dark)
        XCUIDevice.shared.press(.home)
        sleep(4)
        save("island-compact")
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.03)).press(forDuration: 1.5)
        sleep(2)
        save("island-expanded")
        withExtendedLifetime(app) {}
    }
}
