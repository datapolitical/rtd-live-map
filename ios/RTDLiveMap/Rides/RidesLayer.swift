import SwiftUI
import UIKit

// The rides layer, added to the map screen with one modifier: the sheet and the link a Live Activity opens.
// The map screen places two small views of its own choosing: the button (RidesButton) and the banners
// (RidesBanners). Nothing here changes how the map or the vehicle card work.
struct RidesLayer: ViewModifier {
    @ObservedObject var hub: RidesHub
    let model: LiveModel
    let site: SiteData      // the app's stop list, for naming the stops in a MyRide file
    let pick: (String) -> Void
    @Binding var command: MapCommand?
    @Environment(\.scenePhase) private var phase

    func body(content: Content) -> some View {
        content
            .environment(\.rides, hub)
            .task {
                hub.stopList = { await site.loadStops() }
                hub.attach(model: model, command: { value in command = value }, pick: pick)
            }
            .onChange(of: phase, initial: true) { _, next in
                hub.setActive(next == .active)
                if next == .background { hub.appWentToBackground() }
            }
            .onOpenURL { url in
                // A file sent to this app from another app's share sheet (a MyRide ride list) is read on this iPhone;
                // any other link is one a Live Activity opens.
                if url.isFileURL { hub.receiveFile(url, fromAnotherApp: true) } else { hub.open(url) }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.protectedDataDidBecomeAvailableNotification)) { _ in
                hub.protectedDataAvailable()
            }
            .sheet(isPresented: $hub.showRides) { RidesRoot(hub: hub, model: model) }
            .confirmationDialog("Keep this ride on your iPhone?", isPresented: $hub.askKeep, titleVisibility: .visible) {
                Button("Keep my rides on this iPhone") { hub.answerKeep(true) }
                Button("Not now", role: .cancel) { hub.answerKeep(false) }
            } message: {
                Text("Rides stay on this iPhone only. You can see, change and delete them under Rides. Nothing is sent anywhere.")
            }
    }
}

// The button that opens the rides screens, drawn like the locate button beside it.
struct RidesButton: View {
    @ObservedObject var hub: RidesHub

    var body: some View {
        Button { hub.present(nil) } label: {
            Image(systemName: "list.bullet.rectangle").font(.headline)
                .frame(width: 46, height: 46)
                .background(.regularMaterial, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Rides and trip settings")
    }
}

// What the rides layer has to say right now: a question about the ride the phone seems to be on, or the trip it
// expects. Nothing shows unless the rider turned the feature on and the app has something to ask.
struct RidesBanners: View {
    @ObservedObject var hub: RidesHub

    var body: some View {
        if hub.suggestion != nil || hub.banner != nil {
            VStack(alignment: .leading, spacing: 8) {
                if let suggestion = hub.suggestion { SuggestionBanner(hub: hub, suggestion: suggestion) }
                if let banner = hub.banner { TripBannerView(hub: hub, banner: banner) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private func badgeRoute(_ trip: LearnedTrip) -> Route {
    Route(label: trip.routeLabel, name: "", isRail: false, colorKey: trip.colorKey)
}

struct SuggestionBanner: View {
    @ObservedObject var hub: RidesHub
    let suggestion: RideSuggestion

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Are you on \(suggestion.label)?").font(.subheadline.weight(.semibold))
            Text("Your iPhone has moved along with it for a couple of minutes. Nothing is saved unless you say yes.")
                .font(.footnote).foregroundStyle(.secondary)
            HStack(spacing: 10) {
                Button("Yes, I'm on it") { hub.confirmSuggestion() }.buttonStyle(.borderedProminent)
                Button("Not now") { hub.dismissSuggestion() }.buttonStyle(.bordered)
            }
            .frame(minHeight: 44)
        }
        .padding(12)
        .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 16))
    }
}

struct TripBannerView: View {
    @ObservedObject var hub: RidesHub
    let banner: TripBanner

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            switch banner {
            case .open(let candidate):
                TimelineView(.periodic(from: .now, by: 15)) { clock in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(alignment: .top, spacing: 10) {
                            RouteBadge(route: badgeRoute(candidate.trip))
                            departure(candidate, at: clock.date)
                            Spacer(minLength: 0)
                            Button { hub.closeBanner() } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                                .accessibilityLabel("Close")
                        }
                        Text(candidate.shortWhy).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    }
                }
                HStack(spacing: 8) {
                    Button("Not today") { hub.notToday(candidate) }.buttonStyle(.bordered)
                    Button("Choose another trip") { hub.present(.trips) }.buttonStyle(.bordered)
                    Menu {
                        Button("Stop suggesting this trip", role: .destructive) { hub.stopSuggesting(candidate) }
                    } label: {
                        Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44)
                    }
                    .accessibilityLabel("More")
                }
                .font(.footnote)
                .frame(minHeight: 44)
            case .offer(let first, let second):
                HStack {
                    Text("Are you taking one of these?").font(.subheadline.weight(.semibold))
                    Spacer(minLength: 0)
                    Button { hub.closeBanner() } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                        .accessibilityLabel("Close")
                }
                option(first)
                option(second)
                Button("Choose another trip") { hub.present(.trips) }.buttonStyle(.bordered).font(.footnote)
                    .frame(minHeight: 44)
            }
        }
        .padding(12)
        .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 16))
    }

    // Today's departure first: minutes away, how late, when the vehicle last reported. The reason the app thinks this is
    // the rider's trip comes after it, smaller.
    @ViewBuilder private func departure(_ candidate: Candidate, at date: Date) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(candidate.trip.stopName).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
            if let today = hub.today {
                let line = TripNowText.make(today, at: date)
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(line.lead).font(.title3.bold()).foregroundStyle(color(line.tone)).lineLimit(1).minimumScaleFactor(0.7)
                    if !line.status.isEmpty {
                        Text(line.status).font(.subheadline.weight(.semibold)).foregroundStyle(color(line.tone))
                    }
                }
                Text(line.detail).font(.footnote).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.8)
                if let vehicle = line.vehicle { Text(vehicle).font(.footnote).foregroundStyle(.secondary) }
                if let also = line.also { Text(also).font(.footnote.weight(.semibold)) }
            } else {
                Text("Your usual \(Denver.clock(minutes: candidate.trip.minuteOfDay))").font(.title3.bold())
                Text(hub.todayChecked ? "No live time for this trip right now" : "Checking RTD for today's departure")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func color(_ tone: RideActivityDisplay.Tone) -> Color {
        switch tone {
        case .late, .warning: return .orange
        case .muted: return .secondary
        case .normal, .early: return .primary
        }
    }

    private func option(_ candidate: Candidate) -> some View {
        HStack(spacing: 10) {
            RouteBadge(route: badgeRoute(candidate.trip))
            VStack(alignment: .leading, spacing: 2) {
                Text("\(Denver.clock(minutes: candidate.trip.minuteOfDay)) · \(candidate.trip.stopName)")
                    .font(.footnote.weight(.semibold)).lineLimit(2)
                Text(candidate.why).font(.caption).foregroundStyle(.secondary).lineLimit(3)
            }
            Spacer(minLength: 0)
            Button("Open") { hub.openTrip(candidate) }.buttonStyle(.bordered).font(.footnote)
            Menu {
                Button("Not today") { hub.notToday(candidate) }
                Button("Stop suggesting this trip", role: .destructive) { hub.stopSuggesting(candidate) }
            } label: {
                Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44)
            }
            .accessibilityLabel("More")
        }
    }
}

// The two buttons on the vehicle's card, and the rider's past rides on that vehicle.
struct RideActionsRow: View {
    @ObservedObject var hub: RidesHub
    let item: Vehicle
    let route: Route

    private var following: Bool {
        hub.activities.followed.map { $0.vehicleId == item.id } ?? false
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Divider()
            HStack(spacing: 10) {
                Button { hub.markOnBus(item, route: route) } label: {
                    Label(route.isRail ? "I'm on this train" : "I'm on this bus", systemImage: "person.fill.checkmark")
                        .lineLimit(2).minimumScaleFactor(0.8).frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                Button {
                    if following { hub.stopFollowing() } else { hub.follow(item, route: route) }
                } label: {
                    Label(following ? "Stop following" : "Follow on Lock Screen",
                          systemImage: following ? "xmark.circle" : "lock.iphone")
                        .lineLimit(2).minimumScaleFactor(0.8).frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
            }
            .font(.subheadline)
            if let notice = hub.notice {
                Text(notice).font(.footnote).foregroundStyle(.secondary)
            }
            if let note = hub.followNote(for: item) {
                Text(note).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            pastRides
        }
    }

    @ViewBuilder private var pastRides: some View {
        let past = hub.settings.keepRides ? hub.ridesOn(item.id) : []
        if let last = past.last {
            Button { hub.present(.day(Denver.key(last.boardedAt))) } label: {
                Text("You have ridden \(item.number) \(past.count == 1 ? "once" : "\(past.count) times"), last on \(DayTitle.text(forKey: Denver.key(last.boardedAt)))")
                    .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.leading)
                    .frame(minHeight: 32, alignment: .leading)
            }
            .buttonStyle(.plain)
        }
    }
}
