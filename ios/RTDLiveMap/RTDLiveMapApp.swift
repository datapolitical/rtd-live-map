import SwiftUI
import CoreLocation

@main
struct RTDLiveMapApp: App {
    @UIApplicationDelegateAdaptor(RidesAppDelegate.self) private var appDelegate
    @StateObject private var live: LiveModel
    @StateObject private var browse: BrowseModel

    init() {
        #if DEBUG
        // `-SampleFleet` shows made-up vehicles, stops and times with no network; `-SampleSelect 6142` opens one of
        // the vehicles; `-SamplePickStop 10` picks that stop of its trip; `-SampleCardOpen` opens the card's stop
        // list. SampleSite.swift lists the rest. The CI screenshots use these.
        if CommandLine.arguments.contains("-SampleFleet") {
            let defaults = UserDefaults.standard
            let stop = defaults.integer(forKey: "SamplePickStop")
            let model = LiveModel.example(select: defaults.string(forKey: "SampleSelect"), stop: stop > 0 ? stop : nil)
            let browse = BrowseModel(live: model, site: SiteData(), store: SampleSite.store())
            SampleSite.install(into: browse)
            _live = StateObject(wrappedValue: model)
            _browse = StateObject(wrappedValue: browse)
            return
        }
        #endif
        let model = LiveModel()
        _live = StateObject(wrappedValue: model)
        _browse = StateObject(wrappedValue: BrowseModel(live: model, site: SiteData()))
    }

    var body: some Scene {
        WindowGroup {
            #if DEBUG
            if let scenario = LockCardScenario.requested {
                LockCardProbe(name: scenario)
            } else if let screen = RidesGallery.requested {
                RidesGallery(screen: screen)
            } else if let screen = MeetingGallery.requested {
                MeetingGallery(screen: screen)
            } else {
                MapScreen(model: live, browse: browse)
            }
            #else
            MapScreen(model: live, browse: browse)
            #endif
        }
    }
}

@MainActor
final class Locator: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published var denied = false          // only a real refusal or restriction sets this, and only after a tap on the arrow
    @Published var locating = false
    @Published private(set) var authorized = false
    @Published private(set) var command: MapCommand?     // the arrow's answer
    @Published private(set) var openFix: MapCommand?     // the first reading after open, for the map to use once
    private let manager = CLLocationManager()
    private var retries = 0
    private var opening = false     // the reading asked for at open is still to come: no spinner, no message
    private var openStarted = false

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        authorized = Self.allowed(manager.authorizationStatus)
    }

    private static func allowed(_ status: CLAuthorizationStatus) -> Bool {
        status == .authorizedAlways || status == .authorizedWhenInUse
    }

    // map.js asks for the position when the page opens. Once per launch; a refusal is not mentioned.
    func startOnOpen() {
        guard !openStarted else { return }
        openStarted = true
        switch OpenAsk.onOpen(manager.authorizationStatus) {
        case .askPermission:
            opening = true
            manager.requestWhenInUseAuthorization()
        case .readNow:
            opening = true
            manager.requestLocation()
        case .nothing:
            break
        }
    }

    func locate() {
        locating = true
        opening = false
        retries = 0
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .authorizedAlways, .authorizedWhenInUse: manager.requestLocation()
        default: locating = false; denied = true
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        authorized = Self.allowed(manager.authorizationStatus)
        if locating, manager.authorizationStatus != .notDetermined {
            locate()
        } else if opening, manager.authorizationStatus != .notDetermined {
            if authorized { manager.requestLocation() } else { opening = false }
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let point = locations.last else { return }   // no fix yet: nothing to say
        if locating {
            locating = false
            command = MapCommand(.street, [point.coordinate])
        } else if opening {
            opening = false
            openFix = MapCommand(.street, [point.coordinate])
        }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if !locating {
            opening = false   // at open: no message, and the dot comes from the map's own updates
            return
        }
        switch LocationFailure.classify(error) {
        case .denied:
            locating = false
            denied = true
        case .retry where retries < 2:
            retries += 1
            Task { [weak self] in
                do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
                guard let self, self.locating else { return }
                self.manager.requestLocation()
            }
        case .retry, .quiet:
            locating = false
        }
    }
}

struct MapScreen: View {
    @ObservedObject var model: LiveModel
    @ObservedObject var browse: BrowseModel
    @StateObject private var locator = Locator()
    @StateObject private var rides = RidesHub.standard()
    @StateObject private var connection = ConnectionModel()
    @StateObject private var meetings = MeetingHub.standard()
    @Environment(\.scenePhase) private var phase
    @State private var command: MapCommand?
    @State private var showSearch = false
    @State private var showSettings = false
    @State private var sampleFind = ""
    @State private var expanded = MapScreen.startsOpen
    @State private var roomHeight: CGFloat = 800
    @State private var openFix = OpenFix()
    @State private var handTouched = false

    private static var startsOpen: Bool {
        #if DEBUG
        CommandLine.arguments.contains("-SampleCardOpen")
        #else
        false
        #endif
    }

    // The sample screenshots do not ask, so no system dialog sits over them, except the one that shows the first open.
    private static var asksOnOpen: Bool {
        #if DEBUG
        !CommandLine.arguments.contains("-SampleFleet") || CommandLine.arguments.contains("-SampleAskOnOpen")
        #else
        true
        #endif
    }

    private var tripStops: [Arrival] {
        if case .ready(let rows) = model.stops { return rows }
        return []
    }

    var body: some View {
        VStack(spacing: 0) {
            ZStack(alignment: .topLeading) {
                TimelineView(.periodic(from: .now, by: 10)) { clock in
                    let now = clock.date.timeIntervalSince1970
                    TransitMap(scene: connection.focused(rides.marked(browse.scene(fleet: model.fleet, now: now)), fleet: model.fleet, now: now),
                               routes: model.fleet?.routes ?? [:],
                               selection: model.selection, selectedLine: model.selected?.line ?? "",
                               stops: tripStops, pickedStop: model.state.stop, following: model.state.following,
                               command: command, now: now,
                               showLocation: phase == .active && locator.authorized,
                               example: model.link == .example,
                               pick: { if !connection.picked($0) { browse.pickVehicle($0) } },
                               pickStop: { pickStop($0, fromMap: true) },
                               pickHub: { browse.tapHub($0) },
                               dismiss: { model.select(nil) },
                               riderMoved: {
                                   model.riderMoved()
                                   browse.handMoved()
                                   connection.handMoved()
                                   rides.touched()
                                   handTouched = true
                               },
                               viewChanged: { browse.mapMoved($0) },
                               riderFixed: { browse.riderFixed($0) })
                }
                .ignoresSafeArea(edges: .top)
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .top) {
                        FeedStatus(model: model)
                        Spacer(minLength: 4)
                        RidesButton(hub: rides).hiddenFor(connection)
                        Button {
                            rides.touched()
                            locator.locate()
                        } label: {
                            Group {
                                if locator.locating { ProgressView() }
                                else { Image(systemName: "location.fill").font(.headline) }
                            }
                            .frame(width: 46, height: 46)
                            .background(.regularMaterial, in: Circle())
                        }
                        .accessibilityLabel("Center on my location")
                        .disabled(locator.locating)
                        .hiddenFor(connection)
                    }
                    StationStrip(browse: browse, live: model).hiddenFor(connection)
                }
                .padding(.horizontal, 14)
                .padding(.top, 8)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            panel
        }
        .background(GeometryReader { Color.clear.preference(key: RoomHeightKey.self, value: $0.size.height) })
        .onPreferenceChange(RoomHeightKey.self) { if $0 > 0 { roomHeight = $0 } }
        .onChange(of: phase, initial: true) { _, next in
            if next == .active { model.activate() }
            else if next == .background { model.enterBackground() }
            browse.setActive(next == .active)
            connection.setActive(next == .active)
            if next == .background { connection.wentToBackground() }
        }
        .onChange(of: connection.command?.token) { _, _ in
            if let point = connection.command { command = point }
        }
        .task {
            // The Lock Screen card of a followed pair; the sample screens (no network) have none.
            var cards = true
            #if DEBUG
            cards = model.link != .example
            #endif
            if cards {
                connection.useCards(ConnectionActivities(location: rides.location, diagnostics: rides.diagnostics,
                                                         vehicleCardUp: { rides.activities.followed != nil },
                                                         handCardUp: { AutomaticCards.replacesConnection(followed: rides.activities.followed) },
                                                         endVehicleCard: { rides.stopFollowing() }))
            }
            rides.connectionFollowed = { connection.pair != nil }
            connection.attach(live: model, browse: browse)
        }
        .onReceive(rides.activities.$followed) { if AutomaticCards.replacesConnection(followed: $0) { connection.vehicleCardStarted() } }
        .onOpenURL { url in if let target = ConnectionLink.parse(url) { connection.opened(mine: target.mine, theirs: target.theirs) } }
        .onChange(of: locator.command?.token) { _, _ in
            if let point = locator.command { command = point }
        }
        .onChange(of: locator.openFix?.token) { _, _ in
            // The first reading after open: the same rule as the web's page (see OpenFix). `command` is non-nil once
            // anything else has moved the map.
            guard let point = locator.openFix else { return }
            if openFix.moves(riderMoved: handTouched, framed: command != nil || rides.banner != nil) { command = point }
        }
        .task { if Self.asksOnOpen { locator.startOnOpen() } }
        .onChange(of: browse.command?.token, initial: true) { _, _ in
            if let next = browse.command { command = next }
        }
        .modifier(RidesLayer(hub: rides, model: model, site: browse.site, pick: { browse.pickVehicle($0) }, command: $command))
        .modifier(MeetingLayer(hub: meetings, rides: rides, browse: browse, model: model, connected: { connection.pair != nil }, command: $command))
        .onChange(of: model.selection) { _, _ in expanded = false }
        .alert("Location unavailable", isPresented: $locator.denied) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("You can still search by route, stop or vehicle. To use your location, check Location Services in Settings.")
        }
        .sheet(isPresented: $showSearch) {
            FindSheet(browse: browse, initial: sampleFind)
        }
        .sheet(isPresented: $showSettings) {
            SettingsSheet(browse: browse, live: model)
                .environment(\.meetings, meetings)
        }
        .task {
            #if DEBUG
            guard model.link == .example else { return }
            do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
            SampleSite.start(browse)
            if let text = SampleSite.argument("-SampleFind") {
                sampleFind = text
                showSearch = true
            }
            if SampleSite.flag("-SampleSettings") { showSettings = true }
            SampleConnection.start(connection, live: model, browse: browse)
            #endif
        }
        .environment(\.connection, connection)
    }

    // How much of the room the connection panel may take before it scrolls. The sample pictures at the largest text size can ask
    // for more (`-SampleTallPanel`) so that the buttons at the foot of the panel ("Next 20") are in the picture; the app never does.
    private var connectionPanelShare: CGFloat {
        #if DEBUG
        if SampleSite.flag("-SampleTallPanel") { return 0.9 }
        #endif
        return 0.55
    }

    // The connection card is what the panel shows only when nothing else has taken its place.
    private var connectionPanel: Bool {
        connection.showsCard && model.selection == nil && browse.stop == nil && browse.departurePick == nil && browse.filter == nil
    }

    // MARK: The panel along the bottom

    private var panel: some View {
        VStack(spacing: 10) {
            if let id = model.selection {
                if let fleet = model.fleet, let item = model.selected, !item.atGarage {
                    VehicleCard(model: model, site: browse.site, item: item, route: fleet.route(item.line), expanded: $expanded,
                                recenter: {
                                    model.recenter()
                                    command = MapCommand(.center, [item.coordinate])
                                },
                                pickStop: { pickStop($0, fromMap: false) },
                                backToBus: { returnToBus() },
                                openStop: { browse.openStop(number: $0) },
                                maxHeight: roomHeight * 0.55)
                } else {
                    HStack {
                        Text("Vehicle \(Vehicle.plainNumber(id)) is no longer on the map.").font(.subheadline)
                        Spacer()
                        CloseButton { model.select(nil) }
                    }
                }
            } else if let pick = browse.stop {
                StopCardView(browse: browse, live: model, site: browse.site, pick: pick, openBus: openBus)
            } else if browse.departurePick != nil {
                DepartureCard(browse: browse, live: model)
            } else if browse.filter != nil {
                RouteBar(browse: browse, live: model)
            } else if connection.showsCard {
                ConnectionCard(model: connection, maxHeight: roomHeight * connectionPanelShare)
            }
            MeetingBanner(hub: meetings)
            RidesBanners(hub: rides)
            if let notice = browse.notice {
                Text(notice).font(.footnote).foregroundStyle(.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .onTapGesture { browse.notice = nil }
                    .task(id: notice) {
                        do { try await Task.sleep(for: .seconds(6)) } catch { return }
                        browse.notice = nil
                    }
            }
            if (!expanded || model.selection == nil || model.selected == nil) && !connectionPanel {
                HStack(spacing: 10) {
                    Button {
                        rides.touched()
                        sampleFind = ""
                        showSearch = true
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "magnifyingglass").foregroundStyle(.tint)
                            Text("Find a route, stop or bus").foregroundStyle(.secondary)
                            Spacer()
                        }
                        .padding(.horizontal, 16)
                        .frame(minHeight: 48)
                        .background(Color(uiColor: .tertiarySystemFill), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    Button {
                        showSettings = true
                    } label: {
                        Image(systemName: "gearshape.fill").font(.headline)
                            .frame(width: 48, height: 48)
                            .background(Color(uiColor: .tertiarySystemFill), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Settings")
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(.regularMaterial)
        .fixedSize(horizontal: false, vertical: true)
        .layoutPriority(1)
    }

    // A bus on a stop's list: its card opens and the map goes to it.
    private func openBus(_ trip: String) {
        guard let vehicle = model.fleet?.vehicles.values.first(where: { $0.trip == trip }) else { return }
        browse.pickVehicle(vehicle.id)
        command = MapCommand(.street, [vehicle.coordinate])
    }

    private func pickStop(_ sequence: Int, fromMap: Bool) {
        browse.site.needPhotos() // so the stop's "Show me the stop" button is there when it has a photo
        let before = model.state.stop
        if let point = model.pickStop(sequence, fromMap: fromMap) {
            command = MapCommand(.stop, [point])
        } else if before == sequence, !fromMap {
            returnToBus()
        }
    }

    private func returnToBus() {
        model.backToBus()
        if let item = model.selected { command = MapCommand(.center, [item.coordinate]) }
    }
}

struct CloseButton: View {
    let close: () -> Void
    var body: some View {
        Button(action: close) {
            Image(systemName: "xmark.circle.fill").font(.title2).foregroundStyle(.secondary)
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("Close")
    }
}

func elapsed(_ seconds: Int) -> String {
    if seconds < 60 { return "\(seconds)s ago" }
    if seconds < 3600 { return "\(seconds / 60) min ago" }
    return "\(seconds / 3600) hr ago"
}

extension LiveModel {
    // What the status line says about the feed. `live` is the normal case, which the map says nothing about: the web shows
    // its status pill only while the map is not live (display.mjs statusPill, live-status.mjs).
    func feedStatus(at now: TimeInterval) -> (text: String, color: Color, live: Bool) {
        let age = fleet?.age(at: now)
        let suffix = age.map { " · " + elapsed($0) } ?? ""
        switch link {
        case .example: return ("Sample vehicles", .indigo, false)
        case .incompatible: return ("App update required", .red, false)
        case .retrying: return ("Reconnecting" + suffix, .orange, false)
        default: break
        }
        if confirmed, let age, age <= 180 { return ("Fleet" + suffix, age <= 45 ? .green : .orange, true) }
        if age != nil { return ("Last known" + suffix, .orange, false) }
        if link == .waiting { return ("Waiting for RTD", .orange, false) }
        return ("Connecting…", .secondary, false)
    }
}

// The height the map screen has; the vehicle card's share of it is taken from this.
private struct RoomHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

// Shown only while the map is not live (reconnecting, last known, waiting, sample vehicles); a tap refreshes. While it is live
// the feed's age and a refresh are in Settings, under Debug information. Solid, so the map's labels do not show through.
private struct FeedStatus: View {
    @ObservedObject var model: LiveModel

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let value = model.feedStatus(at: context.date.timeIntervalSince1970)
            if !value.live {
                Button { if model.link != .example { model.refresh() } } label: {
                    HStack(spacing: 8) {
                        Circle().fill(value.color).frame(width: 9, height: 9)
                        Text(value.text).font(.subheadline.weight(.semibold)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.75)
                        if model.link != .example { Image(systemName: "arrow.clockwise").font(.caption.bold()) }
                    }
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 15).frame(minHeight: 44)
                    .background(Color(uiColor: .systemBackground), in: Capsule())
                    .overlay(Capsule().stroke(value.color, lineWidth: 1))
                    .shadow(color: .black.opacity(0.25), radius: 2, y: 1)
                }
                .buttonStyle(.plain)
                .accessibilityHint(model.link == .example ? "" : "Refresh vehicle positions")
            }
        }
    }
}

#if DEBUG
#Preview("Downtown Denver") {
    let model = LiveModel.example()
    return MapScreen(model: model, browse: BrowseModel(live: model, site: SiteData(), store: SampleSite.store()))
}
#endif
