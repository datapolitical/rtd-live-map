import XCTest

// Looks at the Live Activity the way iOS draws it on a locked iPhone, which is not how the app's own sample gallery draws
// it. The app (a Debug build) starts a real Live Activity from made-up data (DebugLockCard.swift); this test locks the
// simulator, wakes the Lock Screen and saves a screenshot of it. ios/lock-screen.sh then reads the screenshots and
// the activity archive the system keeps, and fails when the card is blank.
//
// Locking uses a private XCUIDevice call. That is fine here: this is test code, it never ships, and the app itself
// calls nothing private.
final class LockScreenUITests: XCTestCase {
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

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
        let shot = XCUIScreen.main.screenshot()
        let path = folder + "/" + name + ".png"
        do {
            try shot.pngRepresentation.write(to: URL(fileURLWithPath: path))
            note("saved \(name).png")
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
        note("the Lock Screen asked about Live Activities: answering \(answers.element(boundBy: 0).label)")
        save("prompt")
        answers.element(boundBy: 0).tap()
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
        app.launch()
        let status = app.staticTexts["lockcard.status"]
        XCTAssertTrue(status.waitForExistence(timeout: 30), "the check page did not open for \(scenario)")
        let started = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label BEGINSWITH 'started'"), object: status)
        XCTAssertEqual(XCTWaiter().wait(for: [started], timeout: 30), .completed,
                       "the Live Activity did not start for \(scenario): \(status.label)")
        note("\(scenario): \(status.label)")
        return app
    }

    // What the Lock Screen's accessibility tree says the big text is, e.g. "9 minutes" (nil while the card is not there).
    private func bigText() -> String? {
        let found = springboard.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "[0-9]+ minutes?|now")).firstMatch
        return found.exists ? found.label : nil
    }

    // Waits for the card to be on the Lock Screen (answering the Live Activities question if it comes first).
    @discardableResult
    private func waitForBigText(_ seconds: TimeInterval) -> String? {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            allowIfAsked()
            if let text = bigText() { return text }
            sleep(2)
        }
        return bigText()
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

    private let states = ["short", "long", "late", "lastknown", "scheduled"]

    func testDark() { looks(at: states, .dark, "dark") }

    func testLight() { looks(at: states, .light, "light") }

    // Nothing updates the card between the looks: the minutes must go down by themselves. Each look is a wake of the Lock
    // Screen after the screen slept for a while; the big text is read from the accessibility tree and written to steps.log
    // with the seconds since the start, which ios/lock-screen-check.py compares with the clock.
    func testCountsDown() {
        start("short", .dark)
        let began = Date()
        func reading(_ name: String) {
            let seconds = Int(Date().timeIntervalSince(began))
            note("reading \(name) \(seconds) s after the start: \(bigText() ?? "none")")
        }
        sleep(3)
        pressLock()          // asleep
        sleep(3)
        pressLock()          // awake on the Lock Screen
        waitForBigText(25)
        save("tick-0")
        reading("look-0")
        copyArchives("tick-0")
        for (index, wait) in [40, 40, 45].enumerated() {
            pressLock()      // asleep again, as a phone in a pocket is
            sleep(UInt32(wait))
            pressLock()
            sleep(3)
            waitForBigText(10)
            reading("look-\(index + 1)")
        }
        save("tick-1")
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
