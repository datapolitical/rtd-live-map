import SwiftUI
import CoreLocation

@main
struct RTDLiveMapApp: App {
    @StateObject private var live: LiveModel

    init() {
        #if DEBUG
        if CommandLine.arguments.contains("-SampleFleet") {
            _live = StateObject(wrappedValue: LiveModel.example())
            return
        }
        #endif
        _live = StateObject(wrappedValue: LiveModel())
    }

    var body: some Scene {
        WindowGroup { MapScreen(model: live) }
    }
}

@MainActor
final class Locator: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published var denied = false
    @Published var locating = false
    @Published var focus: Focus?
    private let manager = CLLocationManager()

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    func locate() {
        locating = true
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()
        case .authorizedAlways, .authorizedWhenInUse: manager.requestLocation()
        default: locating = false; denied = true
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if locating, manager.authorizationStatus != .notDetermined { locate() }
        if manager.authorizationStatus == .denied || manager.authorizationStatus == .restricted {
            focus = nil
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        locating = false
        guard let point = locations.last else { denied = true; return }
        focus = Focus(points: [point.coordinate])
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        locating = false
        denied = true
    }
}

struct MapScreen: View {
    @ObservedObject var model: LiveModel
    @StateObject private var locator = Locator()
    @Environment(\.scenePhase) private var phase
    @State private var focus: Focus?
    @State private var showSearch = false
    @State private var members: Set<String>?
    @State private var expanded = false

    var body: some View {
        VStack(spacing: 0) {
            ZStack(alignment: .topLeading) {
                TimelineView(.periodic(from: .now, by: 10)) { clock in
                    TransitMap(vehicles: model.visible, routes: model.fleet?.routes ?? [:],
                               selection: model.selection, focus: focus,
                               now: clock.date.timeIntervalSince1970, lastKnown: !model.confirmed,
                               showLocation: phase == .active && locator.focus != nil, example: model.link == .example,
                               pick: selectVehicle, group: { ids in
                                   members = Set(ids)
                                   showSearch = true
                               })
                }
                .ignoresSafeArea(edges: .top)
                HStack(alignment: .top) {
                    FeedStatus(model: model)
                    Spacer(minLength: 4)
                    Button {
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
                }
                .padding(.horizontal, 14)
                .padding(.top, 8)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            VStack(spacing: 10) {
                if let id = model.selection {
                    if let fleet = model.fleet, let item = model.selected, !item.atGarage {
                        VehicleCard(model: model, item: item, route: fleet.route(item.line),
                                    expanded: $expanded, recenter: { focus = Focus(points: [item.coordinate]) })
                    } else {
                        HStack {
                            Text("Vehicle \(id) is no longer on the map.").font(.subheadline)
                            Spacer()
                            CloseButton { model.select(nil) }
                        }
                    }
                } else if let line = model.filter {
                    HStack {
                        if let route = model.fleet?.route(line) { RouteBadge(route: route) }
                        Text("\(model.visible.count) vehicles").font(.headline)
                        Spacer()
                        Button("Fit route") { fitRoute() }.disabled(model.visible.isEmpty)
                        CloseButton { model.filter = nil }
                    }
                }
                if !expanded || model.selection == nil || model.selected == nil {
                    Button {
                        members = nil
                        showSearch = true
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: "magnifyingglass").foregroundStyle(.tint)
                            Text("Find a route or vehicle").foregroundStyle(.secondary)
                            Spacer()
                        }
                        .padding(.horizontal, 16)
                        .frame(minHeight: 48)
                        .background(Color(uiColor: .tertiarySystemFill), in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 10)
            .background(.regularMaterial)
            .fixedSize(horizontal: false, vertical: true)
            .layoutPriority(1)
        }
        .onChange(of: phase, initial: true) { _, next in
            if next == .active { model.activate() }
            else if next == .background { model.deactivate() }
        }
        .onChange(of: locator.focus?.token) { _, _ in
            if let point = locator.focus { focus = point }
        }
        .onChange(of: model.selection) { _, _ in expanded = false }
        .alert("Location unavailable", isPresented: $locator.denied) {
            Button("OK", role: .cancel) {}
        } message: {
            Text("You can still search by route or vehicle. To use your location, check Location Services in Settings.")
        }
        .sheet(isPresented: $showSearch) {
            SearchSheet(model: model, members: members, pick: { id in
                model.filter = nil
                selectVehicle(id)
            }, filter: { line in
                model.select(nil)
                model.filter = line
                fitRoute()
            })
        }
    }

    private func selectVehicle(_ id: String) {
        model.select(id)
        if let item = model.selected { focus = Focus(points: [item.coordinate]) }
    }

    private func fitRoute() {
        focus = Focus(points: model.visible.map(\.coordinate))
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

private struct FeedStatus: View {
    @ObservedObject var model: LiveModel

    private func status(_ now: TimeInterval) -> (String, Color) {
        let age = model.fleet?.age(at: now)
        let suffix = age.map { " · " + elapsed($0) } ?? ""
        switch model.link {
        case .example: return ("Sample vehicles", .indigo)
        case .incompatible: return ("App update required", .red)
        case .retrying: return ("Reconnecting" + suffix, .orange)
        default: break
        }
        if model.confirmed, let age, age <= 180 {
            return ("Fleet" + suffix, age <= 45 ? .green : .orange)
        }
        if age != nil { return ("Last known" + suffix, .orange) }
        if model.link == .waiting { return ("Waiting for RTD", .orange) }
        return ("Connecting…", .secondary)
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let value = status(context.date.timeIntervalSince1970)
            Button { model.refresh() } label: {
                HStack(spacing: 8) {
                    Circle().fill(value.1).frame(width: 9, height: 9)
                    Text(value.0).font(.subheadline.weight(.semibold)).monospacedDigit()
                    if model.link != .example { Image(systemName: "arrow.clockwise").font(.caption.bold()) }
                }
                .padding(.horizontal, 15).frame(minHeight: 44)
                .background(.regularMaterial, in: Capsule())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Refresh vehicle positions")
            .disabled(model.link == .example)
        }
    }
}

#if DEBUG
#Preview("Downtown Denver") {
    MapScreen(model: LiveModel.example())
}
#endif
