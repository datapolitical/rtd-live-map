import SwiftUI

// The screens for bringing in a ride list from a file, and what the hub does for them. The file comes from the system
// file picker (Trip suggestions and alerts, "Import ride history") or from another app's share sheet. It is read on this iPhone and nowhere
// else: this code makes no request. Nothing is added until the rider has seen what is in the file
// and tapped Add.

enum ImportState {
    case idle
    case reading
    case offer(ImportOffer)
    case problem(String, showFormat: Bool)     // the words, and whether to offer the file format sheet
    case done(added: Int, already: Int)
}

enum ImportFileAccess {
    // The file's bytes. A copy another app handed to this one (it sits in this app's own folder) is deleted once read.
    static func read(_ url: URL, deleteCopy: Bool) -> Result<Data, ImportProblem> {
        let scoped = url.startAccessingSecurityScopedResource()
        defer {
            if scoped { url.stopAccessingSecurityScopedResource() }
            if deleteCopy, inThisAppsFolder(url) { try? FileManager.default.removeItem(at: url) }
        }
        do {
            let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            guard size <= MyRideImport.largestFile else { return .failure(.tooBig) }
            return .success(try Data(contentsOf: url))
        } catch {
            return .failure(.unreadable)
        }
    }

    private static func inThisAppsFolder(_ url: URL) -> Bool {
        guard url.isFileURL else { return false }
        let home = URL(fileURLWithPath: NSHomeDirectory()).resolvingSymlinksInPath().path
        return url.resolvingSymlinksInPath().path.hasPrefix(home + "/")
    }
}

extension RidesHub {
    // A file chosen in the picker, or sent to this app from another app's share sheet.
    func receiveFile(_ url: URL, fromAnotherApp: Bool) {
        importState = .reading
        showImportPage()
        let name = url.lastPathComponent
        Task { [weak self] in
            let loaded = await Task.detached(priority: .userInitiated) {
                ImportFileAccess.read(url, deleteCopy: fromAnotherApp)
            }.value
            await self?.prepareOffer(loaded, fileName: name)
        }
    }

    // The picker could not hand over the file.
    func importFailed() {
        importState = .problem(ImportProblem.unreadable.message, showFormat: false)
        showImportPage()
    }

    // Reads the file's text against the app's stop list and works out what is new. Nothing is added here.
    private func prepareOffer(_ loaded: Result<Data, ImportProblem>, fileName: String) async {
        let data: Data
        switch loaded {
        case .failure(let problem):
            show(.problem(problem.message, showFormat: problem.explainsFormat))
            return
        case .success(let bytes):
            data = bytes
        }
        // The file is checked first with no stop list, so a wrong file is named as one even when the list is out of reach.
        if case .failure(let problem) = MyRideImport.read(data, fileName: fileName, stops: .empty) {
            show(.problem(problem.message, showFormat: problem.explainsFormat))
            return
        }
        await store.load()
        guard store.isReady else {
            show(.problem("The rides saved on this iPhone cannot be read right now. Unlock the phone and choose the file again. Nothing was added.", showFormat: false))
            return
        }
        guard let list = await stopList() else {
            show(.problem("The app needs its list of RTD stops to name the stops in this file, and the list is not on this iPhone yet. Connect to the internet once, then choose the file again. Nothing from your file is sent. Nothing was added.", showFormat: false))
            return
        }
        let stops = ImportStops(list)
        let result = await Task.detached(priority: .userInitiated) {
            MyRideImport.read(data, fileName: fileName, stops: stops)
        }.value
        switch result {
        case .failure(let problem): show(.problem(problem.message, showFormat: problem.explainsFormat))
        case .success(let file): show(.offer(ImportOffer(fileName: fileName, file: file, book: store.book)))
        }
    }

    // A late answer is dropped when the rider has already left the import page.
    private func show(_ state: ImportState) {
        importState = showRides && path.contains(.importFile) ? state : .idle
    }

    private func showImportPage() {
        if showRides {
            if path.last != .importFile { path.append(.importFile) }
        } else {
            present(.importFile)
        }
    }

    // Add: the rides that are not here yet, once.
    func addImported() {
        guard case .offer(let offer) = importState else { return }
        guard let added = store.addImported(offer.file.rides) else {
            importState = .problem("The rides saved on this iPhone cannot be read right now. Unlock the phone and try again. Nothing was added.", showFormat: false)
            return
        }
        if added > 0, !settings.keepRides { settings.keepRides = true }
        importState = .done(added: added, already: offer.file.rides.count - added)
    }

    // The rider is finished with the import page (Cancel, Close, Done or the back arrow).
    func finishImport() {
        if case .reading = importState { return }
        importState = .idle
    }

    // Takes away every imported ride, after the rider has said yes. Rides recorded in the app stay.
    func removeImported() {
        guard let removed = store.removeImported() else {
            say("The rides saved on this iPhone cannot be read right now")
            return
        }
        say(ImportWords.removed(removed))
    }
}

struct ImportScreen: View {
    @ObservedObject var hub: RidesHub
    @Environment(\.dismiss) private var dismiss
    @State private var showFormat = false

    var body: some View {
        List {
            switch hub.importState {
            case .idle:
                Section {
                    Text(ImportWords.idle)
                        .foregroundStyle(.secondary)
                }
            case .reading:
                Section {
                    HStack(spacing: 12) {
                        ProgressView()
                        Text(ImportWords.reading)
                    }
                } footer: {
                    Text(ImportWords.readingFooter)
                }
            case .offer(let offer):
                OfferSections(hub: hub, offer: offer, close: close)
            case .problem(let text, let showFormat):
                Section {
                    Text(text)
                    if showFormat {
                        Button(ImportWords.formatLink) { self.showFormat = true }
                    }
                    Button("Close") { close() }
                } footer: {
                    Text(ImportWords.problemFooter)
                }
            case .done(let added, let already):
                Section {
                    Text(added == 0 ? "Nothing was added." : "Added \(ImportWords.rides(added)) to this iPhone.")
                        .font(.headline)
                    if already > 0 {
                        Text("\(ImportWords.rides(already)) in the file \(already == 1 ? "was" : "were") already here and \(already == 1 ? "was" : "were") not added again.")
                            .foregroundStyle(.secondary)
                    }
                    NavigationLink(value: RidesPage.calendar) { Label("Open the calendar", systemImage: "calendar") }
                    Button("Done") { close() }
                } footer: {
                    Text(ImportWords.doneFooter)
                }
            }
        }
        .navigationTitle(ImportWords.sectionTitle)
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showFormat) { FileFormatSheet() }
        .onDisappear {
            // Leaving the page by the back arrow is Cancel. After an add, the page can be returned to from the calendar, so it keeps its answer.
            if case .done = hub.importState { return }
            hub.finishImport()
        }
    }

    private func close() {
        hub.finishImport()
        dismiss()
    }
}

// What is in the file, before anything is added.
private struct OfferSections: View {
    @ObservedObject var hub: RidesHub
    let offer: ImportOffer
    let close: () -> Void

    var body: some View {
        let summary = offer.file.summary
        if summary.incomplete {
            Section {
                Label {
                    Text(ImportWords.warningIncomplete)
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                }
            }
        }
        Section {
            LabeledContent("File") {
                Text(offer.fileName).lineLimit(2).multilineTextAlignment(.trailing)
            }
            LabeledContent("Rides in the file", value: "\(summary.rides)")
            if let first = summary.first { LabeledContent("First ride", value: ImportWords.date(first)) }
            if let last = summary.last { LabeledContent("Last ride", value: ImportWords.date(last)) }
            LabeledContent("Already on this iPhone", value: "\(offer.already)")
            LabeledContent("Rows skipped", value: "\(summary.skippedCount)")
            LabeledContent("To be added", value: "\(offer.fresh.count)")
        } header: {
            Text("What is in the file")
        } footer: {
            let notes = ImportWords.notes(summary)
            if !notes.isEmpty { Text(notes.joined(separator: "\n")) }
        }
        Section {
            if offer.fresh.isEmpty {
                Text(ImportWords.nothingNew).foregroundStyle(.secondary)
                Button("Close") { close() }
            } else {
                Button("Add \(ImportWords.rides(offer.fresh.count))") { hub.addImported() }
                    .fontWeight(.semibold)
                Button("Cancel", role: .cancel) { close() }
            }
        } footer: {
            Text(ImportWords.addFooter(keepIsOff: !hub.settings.keepRides))
        }
    }
}

// The file format, in plain words, with an example that imports. Opened by the info button in Trip suggestions and alerts and by the
// "not a ride list" message.
struct FileFormatSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(FileFormatWords.overview)
                }
                Section {
                    ForEach(FileFormatWords.columns) { column in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(column.name).font(.system(.body, design: .monospaced).weight(.semibold))
                            Text(column.words).foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 2)
                        .accessibilityElement(children: .combine)
                    }
                } header: {
                    Text(FileFormatWords.neededHeader)
                }
                Section {
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(FileFormatWords.example)
                            .font(.system(.footnote, design: .monospaced))
                            .fixedSize(horizontal: true, vertical: false)
                            .textSelection(.enabled)
                    }
                    Button(copied ? FileFormatWords.copied : FileFormatWords.copy) {
                        UIPasteboard.general.string = FileFormatWords.example
                        copied = true
                    }
                } header: {
                    Text(FileFormatWords.exampleHeader)
                }
            }
            .navigationTitle(FileFormatWords.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(FileFormatWords.done) { dismiss() }.fontWeight(.semibold)
                }
            }
        }
    }
}
