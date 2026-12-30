import Foundation
import Combine
import CoreLocation

// What the rider has asked the map for, beyond the live vehicles themselves: a route shown alone, a stop's card,
// the stations' boxes, the minutes on the buses, the settings. LiveModel (the connection and the vehicle on the
// card) knows nothing of it. The behaviour is the website's (public/map.js, find-ui.mjs, departures.mjs,
// arrival.mjs); each feature's rules live in its own file: BrowseFind, BrowseStops, BrowseStations, BrowseScene.

struct StopPick: Equatable {
    var place: StopPlace
    var message: StopsMessage?
    var late = false        // the relay has not answered for twelve seconds: say so instead of "Loading"
}

struct DeparturePick: Equatable {
    let hubId: String
    let key: String
}

@MainActor
final class BrowseModel: ObservableObject {
    static let optionsKey = "rtd-map-options"
    static let stopWaitSeconds = 12.0

    let live: LiveModel
    let site: SiteData
    let store: UserDefaults

    // Settings, remembered on the phone (the website keeps the same four in its own storage).
    @Published var options: MapOptions {
        didSet { if options != oldValue { store.set(options.text, forKey: Self.optionsKey) } }
    }

    // The map as it is now, reported by the map itself.
    @Published var view: ViewInfo?
    @Published var rider: RiderFix?
    @Published var command: MapCommand?
    @Published var searchOpen = false

    // A route shown alone (BrowseFind).
    @Published var filter: RouteFilter?
    var takenLines: [String: String] = [:]          // trip group -> the trip asked for to draw its line
    var priorView: [Double]?                        // centre latitude and longitude, then the span, before the first pick
    var movedByHand = false

    // A stop and its card (BrowseStops).
    @Published var stop: StopPick?
    @Published var saved: SavedStopList
    @Published var notice: String?

    // The stations (BrowseStations).
    @Published var expanded: Set<String> = []
    @Published var pickedHub: String?
    @Published var foldOpenHub: String?
    @Published var departurePick: DeparturePick?
    @Published var atStation: [String: Bool] = [:]
    @Published var folded: Set<String> = Set(Hub.all.map(\.id))   // every box starts as the slim line
    @Published var stationMessage: StopsMessage?
    var boxes = BoxClock()
    var hubsFolded = false
    var stationWatching: String?

    // Minutes on the buses near the rider (BrowseStations).
    @Published var nearMessage: StopsMessage?
    @Published var chosen: NearChoice?
    var winners: Set<String> = []

    var active = false
    var bag = Set<AnyCancellable>()
    var ticker: Task<Void, Never>?
    #if DEBUG
    var sampleTick: (() -> Void)?       // the screenshots' made-up answers, renewed every second
    #endif

    lazy var nearFeed = ArrivalFeed { [weak self] message in
        self?.nearMessage = message.problem ? nil : message
    }
    lazy var stationFeed = ArrivalFeed { [weak self] message in
        self?.stationMessage = message.problem ? nil : message
    }
    lazy var stopFeed = ArrivalFeed { [weak self] message in
        guard let self, self.stop != nil else { return }
        self.stop?.message = message
    }

    init(live: LiveModel, site: SiteData, store: UserDefaults = .standard) {
        self.live = live
        self.site = site
        self.store = store
        options = MapOptions(text: store.string(forKey: Self.optionsKey))
        saved = SavedStopList(text: store.string(forKey: SavedStopList.key))
        live.$fleet.receive(on: DispatchQueue.main).sink { [weak self] fleet in
            self?.fleetChanged(fleet)
        }.store(in: &bag)
        live.$state.receive(on: DispatchQueue.main).sink { [weak self] _ in
            self?.syncHubFold()
        }.store(in: &bag)
        site.$near.receive(on: DispatchQueue.main).sink { [weak self] _ in self?.syncNearby() }.store(in: &bag)
        site.$stationTrips.receive(on: DispatchQueue.main).sink { [weak self] _ in self?.syncStationFeed() }.store(in: &bag)
    }

    var nowMs: Double { Date().timeIntervalSince1970 * 1000 }

    // The app is on screen (or not): the second connections and the clock only run while it is.
    func setActive(_ on: Bool) {
        guard on != active else { return }
        active = on
        if on {
            site.retryFailed()
            startTicker()
            refresh()
        } else {
            ticker?.cancel()
            ticker = nil
            nearFeed.stop()
            stationFeed.stop()
            stopFeed.stop()
        }
    }

    func refresh() {
        syncNearby()
        syncStationFeed()
        syncStopFeed()
    }

    private func startTicker() {
        ticker?.cancel()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
                self?.tick()
            }
        }
    }

    // Once a second: the boxes' timers, and what the rider's place and the picked things mean for them.
    func tick() {
        #if DEBUG
        sampleTick?()
        #endif
        syncHubState(fleet: live.fleet, nowMs: nowMs)
    }

    // The relay sent vehicles.
    private func fleetChanged(_ fleet: Fleet?) {
        syncLines(fleet: fleet)
    }

    // MARK: The map reports itself

    func mapMoved(_ info: ViewInfo) {
        var next = info
        next.metresPerPoint = (info.metresPerPoint * 100).rounded() / 100
        guard next != view else { return }
        let hadMinutes = view?.showsMinutes ?? false
        view = next
        if next.showsMinutes != hadMinutes { syncNearby() }
    }

    // The rider panned or pinched: a route's earlier view is not theirs to go back to any more.
    func handMoved() { movedByHand = true }

    func riderFixed(_ fix: RiderFix?) {
        guard fix != rider else { return }
        rider = fix
        updateStations()
        syncNearby()
    }
}
