import Foundation

// Where the rides live: one file in the app's own storage, with complete file protection, left out of backups.
// Nothing here is sent anywhere. The rider can delete one ride, or everything, from the Rides screens.

struct RideFile: Codable, Equatable {
    var version = 1
    var book = RideBook()
    var blocked: [BlockedTrip] = []
    var dismissed: [DismissedTrip] = []
}

enum RideLoad {
    case missing
    case loaded(RideFile)
    case locked      // the file exists but cannot be read now (the phone is locked); try again later
    case damaged     // it was read but not understood; it is set aside, never overwritten
}

// All file work, off the main thread. Writes carry a revision so an older one can never replace a newer one.
actor RideDisk {
    static let folder: URL = URL.applicationSupportDirectory.appending(path: "Rides", directoryHint: .isDirectory)

    private let folder: URL
    private var newest = 0
    private var file: URL { folder.appending(path: "rides.json") }

    init(folder: URL = RideDisk.folder) { self.folder = folder }

    func load() -> RideLoad {
        guard FileManager.default.fileExists(atPath: file.path) else { return .missing }
        guard let data = try? Data(contentsOf: file) else { return .locked }
        if let value = try? JSONDecoder().decode(RideFile.self, from: data), value.version <= 1 { return .loaded(value) }
        let aside = folder.appending(path: "rides-unreadable-\(Int(Date().timeIntervalSince1970)).json")
        try? FileManager.default.moveItem(at: file, to: aside)
        return .damaged
    }

    @discardableResult
    func save(_ value: RideFile, revision: Int) -> Bool {
        guard revision >= newest else { return true }
        newest = revision
        do {
            try prepare()
            let data = try JSONEncoder().encode(value)
            try data.write(to: file, options: [.atomic, .completeFileProtection])
            var mark = URLResourceValues()
            mark.isExcludedFromBackup = true
            var target = file
            try? target.setResourceValues(mark)
            return true
        } catch {
            return false
        }
    }

    // Removes everything this feature keeps: the rides and the alert plan.
    func eraseAll() {
        try? FileManager.default.removeItem(at: folder)
    }

    private func prepare() throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                attributes: [.protectionKey: FileProtectionType.complete])
        var mark = URLResourceValues()
        mark.isExcludedFromBackup = true
        var directory = folder
        try? directory.setResourceValues(mark)
    }
}

enum AddOutcome: Equatable {
    case added
    case duplicate
    case notReady
}

@MainActor
final class RideStore: ObservableObject {
    enum Status: Equatable { case loading, ready, locked, damaged }

    @Published private(set) var book = RideBook()
    @Published private(set) var blocked: [BlockedTrip] = []
    @Published private(set) var dismissed: [DismissedTrip] = []
    @Published private(set) var status = Status.loading

    let disk: RideDisk
    private var revision = 0
    private var loaded = false

    init(disk: RideDisk = RideDisk()) { self.disk = disk }

    var isReady: Bool { loaded }

    // Safe to call again: it does nothing once the file has been read. Called after the first vehicles are on
    // screen, and again when the phone is unlocked if the first try found the file locked.
    func load() async {
        guard !loaded else { return }
        switch await disk.load() {
        case .missing:
            loaded = true
            status = .ready
        case .loaded(let file):
            book = file.book
            blocked = file.blocked
            dismissed = file.dismissed
            loaded = true
            status = .ready
        case .locked:
            status = .locked
        case .damaged:
            loaded = true
            status = .damaged
        }
    }

    private var file: RideFile { RideFile(book: book, blocked: blocked, dismissed: dismissed) }

    private func save() {
        revision += 1
        let snapshot = file
        let mine = revision
        Task { [disk] in await disk.save(snapshot, revision: mine) }
    }

    func add(_ ride: Ride) -> AddOutcome {
        guard loaded else { return .notReady }
        switch book.add(ride) {
        case .added:
            save()
            return .added
        case .duplicate:
            return .duplicate
        }
    }

    func update(_ ride: Ride) {
        guard loaded else { return }
        book.update(ride)
        save()
    }

    // Rides from a MyRide file, skipping the ones already here. Returns how many were added, or nil when the saved
    // rides have not been read yet (nothing is changed then).
    func addImported(_ rides: [Ride]) -> Int? {
        guard loaded else { return nil }
        let added = book.merge(imported: rides)
        if added > 0 { save() }
        return added
    }

    // Takes away every ride that came from a file; rides recorded in the app stay. Nil when the rides are not loaded.
    func removeImported() -> Int? {
        guard loaded else { return nil }
        let removed = book.removeImported()
        if removed > 0 { save() }
        return removed
    }

    func remove(_ id: UUID) {
        guard loaded else { return }
        book.remove(id)
        save()
    }

    func block(_ value: BlockedTrip) {
        guard loaded, !blocked.contains(value) else { return }
        blocked.append(value)
        save()
    }

    func unblock(_ value: BlockedTrip) {
        guard loaded else { return }
        blocked.removeAll { $0 == value }
        save()
    }

    func dismiss(_ value: DismissedTrip, today: String) {
        guard loaded else { return }
        dismissed.removeAll { $0.day != today }       // only today's matter; older ones are dropped
        if !dismissed.contains(value) { dismissed.append(value) }
        save()
    }

    #if DEBUG
    // Made-up rides for the sample screens and the screenshots. Never reads or writes the real file.
    func seedForSamples(_ rides: [Ride]) {
        for ride in rides { _ = book.add(ride) }
        loaded = true
        status = .ready
    }
    #endif

    func eraseEverything() async {
        book.removeAll()
        blocked = []
        dismissed = []
        revision += 1
        await disk.eraseAll()
        loaded = true
        status = .ready
    }
}
