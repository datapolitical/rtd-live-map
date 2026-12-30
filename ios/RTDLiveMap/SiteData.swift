import Foundation

// The files the website publishes next to the map: the stops (stops.json), the stops near a rider (near-stops.json),
// the trips at the stations (station-trips.json) and which stops have a photo (stop-photos.json). The app does not
// carry them: each is downloaded the first time something needs it, kept on the phone, and asked for again at
// the next need so a changed file replaces it. When one cannot be had the screen that needs it says so.

enum Loaded<Value> {
    case idle
    case loading
    case ready(Value)
    case failed

    var value: Value? {
        if case .ready(let value) = self { return value }
        return nil
    }

    var isLoading: Bool {
        if case .loading = self { return true }
        return false
    }

    var needsLoad: Bool {
        switch self {
        case .idle, .failed: return true
        default: return false
        }
    }

    var failed: Bool {
        if case .failed = self { return true }
        return false
    }
}

enum SiteFile: String {
    case stops = "stops.json"
    case near = "near-stops.json"
    case stationTrips = "station-trips.json"
    case photos = "stop-photos.json"
}

actor DataLibrary {
    private let base = URL(string: "https://live.chrisfnicholson.com/")!
    private let folder = URL.cachesDirectory.appending(path: "site-files")
    private let session = URLSession(configuration: .ephemeral)

    // The file, decoded: from the website when it answers (a conditional request, so an unchanged file costs no
    // download), from the copy kept on the phone when it does not. Nil when neither is a file the app can read.
    func load<Value>(_ file: SiteFile, decode: @Sendable (Data) -> Value?) async -> Value? {
        let local = folder.appending(path: file.rawValue)
        let tagFile = folder.appending(path: file.rawValue + ".etag")
        let kept = try? Data(contentsOf: local)
        var request = URLRequest(url: base.appending(path: file.rawValue), cachePolicy: .reloadIgnoringLocalCacheData,
                                 timeoutInterval: 25)
        if kept != nil, let tag = try? String(contentsOf: tagFile, encoding: .utf8), !tag.isEmpty {
            request.setValue(tag, forHTTPHeaderField: "If-None-Match")
        }
        do {
            let (data, response) = try await session.data(for: request)
            if let http = response as? HTTPURLResponse {
                if http.statusCode == 304, let kept, let value = decode(kept) { return value }
                if http.statusCode == 200, let value = decode(data) {
                    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    try? data.write(to: local, options: .atomic)
                    if let tag = http.value(forHTTPHeaderField: "ETag") {
                        try? tag.write(to: tagFile, atomically: true, encoding: .utf8)
                    } else {
                        try? FileManager.default.removeItem(at: tagFile)
                    }
                    return value
                }
            }
        } catch {
            // Offline or slow: the copy on the phone, if there is one.
        }
        if let kept, let value = decode(kept) { return value }
        return nil
    }
}

@MainActor
final class SiteData: ObservableObject {
    @Published var stops: Loaded<StopsFile> = .idle
    @Published var near: Loaded<NearFile> = .idle
    @Published var stationTrips: Loaded<StationTrips> = .idle
    @Published var photos: Loaded<StopPhotoList> = .idle

    private let library = DataLibrary()
    private var stopsTask: Task<StopsFile?, Never>?

    // The stops file for whoever needs it now: waits for a download in progress, tries again after a failure.
    @discardableResult
    func loadStops() async -> StopsFile? {
        if let file = stops.value { return file }
        if let task = stopsTask { return await task.value }
        stops = .loading
        let task = Task { [library] in
            await library.load(.stops, decode: { StopsFile.decode($0) })
        }
        stopsTask = task
        let file = await task.value
        stopsTask = nil
        stops = file.map { Loaded.ready($0) } ?? .failed
        return file
    }

    func needStops() {
        guard stops.needsLoad else { return }
        Task { await self.loadStops() }
    }

    // The app came back to the screen: a file that could not be had is tried again.
    func retryFailed() {
        if near.failed { near = .idle }
        if stationTrips.failed { stationTrips = .idle }
        if photos.failed { photos = .idle }
    }

    func needNear() {
        guard case .idle = near else { return }
        near = .loading
        Task { [library] in
            let file = await library.load(.near, decode: { NearFile.decode($0) })
            self.near = file.map { Loaded.ready($0) } ?? .failed
        }
    }

    func needStationTrips() {
        guard case .idle = stationTrips else { return }
        stationTrips = .loading
        Task { [library] in
            let file = await library.load(.stationTrips, decode: { StationTrips.decode($0) })
            self.stationTrips = file.map { Loaded.ready($0) } ?? .failed
        }
    }

    func needPhotos() {
        guard case .idle = photos else { return }
        photos = .loading
        Task { [library] in
            let file = await library.load(.photos, decode: { StopPhotoList.decode($0) })
            self.photos = file.map { Loaded.ready($0) } ?? .failed
        }
    }
}
