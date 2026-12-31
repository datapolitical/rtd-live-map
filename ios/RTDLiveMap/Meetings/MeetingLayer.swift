import SwiftUI
import CoreLocation

// Calendar trips, added to the map screen with one modifier: it hands the hub what the map is doing, and does what the hub
// asks of the map. Nothing here changes how the map, the vehicle card or the connection work.
struct MeetingLayer: ViewModifier {
    @ObservedObject var hub: MeetingHub
    @ObservedObject var rides: RidesHub
    @ObservedObject var browse: BrowseModel
    @ObservedObject var model: LiveModel
    let connected: () -> Bool
    @Binding var command: MapCommand?
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .environment(\.meetings, hub)
            .task {
                wire()
                await showDetailForSample()
            }
            .onChange(of: phase, initial: true) { _, next in
                wire()
                hub.setActive(next == .active)
            }
            .onChange(of: hub.request?.token) { _, _ in
                if let request = hub.request { go(request) }
            }
            .sheet(isPresented: $hub.showDetail) { MeetingDetailSheet(hub: hub) { record in go(MeetingOpenRequest(automatic: false, record: record)) } }
    }

    // What the map is doing, for the rules that keep the map still when the rider is busy with it.
    private func wire() {
        hub.context = {
            MeetingOpenContext(followingBus: rides.activities.followed != nil, followingConnection: connected(),
                               somethingOpen: model.selection != nil || browse.stop != nil || browse.departurePick != nil
                                   || browse.filter != nil || rides.banner != nil,
                               touched: false)
        }
        rides.onTouched = { hub.riderTouched() }
    }

    private func showDetailForSample() async {
        #if DEBUG
        guard MeetingSamples.scenario == "detail" else { return }
        do { try await Task.sleep(for: .seconds(3)) } catch { return }
        hub.showDetail = true
        #endif
    }

    // Take the map to the trip's first bus or train, or the stop it boards at. The bus is looked up by the trip's id; the
    // fleet may not be here yet when the app has just opened, so it is waited for a few seconds.
    private func go(_ request: MeetingOpenRequest) {
        Task {
            for _ in 0..<16 where model.fleet == nil {
                do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            }
            if request.automatic && !hub.mayStillMove() { return }
            let trips = (model.fleet?.vehicles ?? [:]).mapValues { $0.trip }
            switch MeetingTargetPick.target(for: request.record, vehicleTrips: trips) {
            case .vehicle(let id):
                guard let vehicle = model.fleet?.vehicles[id] else { return }
                browse.pickVehicle(id)
                command = MapCommand(.street, [vehicle.coordinate])
            case .stop(let number, let point):
                if let place = await browse.site.loadStops()?.place(forStop: number) {
                    browse.openStop(place)
                } else {
                    command = MapCommand(.street, [CLLocationCoordinate2D(latitude: point.lat, longitude: point.lon)])
                }
            case .point(let point):
                command = MapCommand(.street, [CLLocationCoordinate2D(latitude: point.lat, longitude: point.lon)])
            }
        }
    }
}
