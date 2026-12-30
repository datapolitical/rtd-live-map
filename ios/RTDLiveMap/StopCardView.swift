import SwiftUI

// A stop's card: its name, what comes next (from the live feed, route by route), the star that saves it on this
// phone, its photo. public/map.js stopCardHtml and syncStopCard.

struct StopCardView: View {
    @ObservedObject var browse: BrowseModel
    @ObservedObject var live: LiveModel
    @ObservedObject var site: SiteData
    let pick: StopPick
    let openBus: (String) -> Void
    @State private var showPhoto = false

    private var place: StopPlace { pick.place }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(place.name).font(.headline).lineLimit(2)
                    let sub = place.subText(routes: 6)
                    if !sub.isEmpty { Text(sub).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
                    if browse.photo(for: place) != nil {
                        Button("See photo ›") { showPhoto = true }
                            .font(.subheadline.weight(.semibold))
                            .frame(minHeight: 32, alignment: .leading)
                    }
                }
                Spacer(minLength: 0)
                Button { browse.toggleSaved(place) } label: {
                    Image(systemName: browse.saved.has(place) ? "star.fill" : "star")
                        .font(.title3).foregroundStyle(browse.saved.has(place) ? Color.yellow : Color.secondary)
                        .frame(width: 44, height: 44)
                }
                .accessibilityLabel(browse.saved.has(place) ? "Remove from saved stops" : "Save this stop")
                CloseButton { browse.closeStop() }
            }
            TimelineView(.periodic(from: .now, by: 5)) { _ in
                list
            }
        }
        .sheet(isPresented: $showPhoto) {
            if let photo = browse.photo(for: place) { StopPhotoSheet(photo: photo) }
        }
    }

    @ViewBuilder private var list: some View {
        switch browse.stopList(fleet: live.fleet) {
        case .none, .some(.waiting):
            Text("Loading arrivals…").font(.subheadline).foregroundStyle(.secondary)
        case .some(.unavailable):
            Text("Arrivals aren't available for this stop right now.").font(.subheadline).foregroundStyle(.secondary)
        case .some(.ready(let departures)):
            if departures.isEmpty {
                Text("RTD's live feed has nothing coming here yet.").font(.subheadline).foregroundStyle(.secondary)
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(Departures.group(departures, byGate: true), id: \.key) { group in
                            row(group)
                        }
                    }
                }
                .frame(maxHeight: 190)
            }
        }
    }

    // One line per route and destination: the next three times, gold when the trip's own vehicle reports and gray
    // when only RTD's prediction is there.
    @ViewBuilder private func row(_ group: DepartureGroup) -> some View {
        let liveDep = group.deps.first { $0.live }
        let rowView = HStack(spacing: 10) {
            RouteBadge(route: self.live.fleet?.routes[group.route] ?? Route(label: group.route, name: "", isRail: false, colorKey: group.route))
            VStack(alignment: .leading, spacing: 1) {
                Text(group.head).font(.subheadline.weight(.semibold)).lineLimit(1)
                if !group.gate.isEmpty { Text(group.gate).font(.caption).foregroundStyle(.secondary) }
            }
            Spacer(minLength: 4)
            ForEach(Array(group.deps.prefix(3).enumerated()), id: \.offset) { _, dep in
                Text(Rider.minutes(dep.seconds))
                    .font(.subheadline.weight(.bold)).monospacedDigit()
                    .foregroundStyle(dep.live ? Color(uiColor: MapInk.goldText) : Color.secondary)
            }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        if let liveDep {
            Button { openBus(liveDep.trip) } label: { rowView }
                .buttonStyle(.plain)
                .accessibilityHint("Show this bus on the map")
        } else {
            rowView
        }
    }
}

// The stop's photo, fetched only now, with its credit and the licence links the survey's pictures need.
struct StopPhotoSheet: View {
    let photo: StopPhoto
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    AsyncImage(url: photo.url) { phase in
                        switch phase {
                        case .success(let image):
                            image.resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: 10))
                        case .failure:
                            Text("The photo could not be loaded right now.").foregroundStyle(.secondary)
                        default:
                            ProgressView().frame(maxWidth: .infinity, minHeight: 200)
                        }
                    }
                    Text(photo.caption).font(.headline)
                    Text(StopPhotoList.credit).font(.footnote).foregroundStyle(.secondary)
                    HStack(spacing: 16) {
                        Link("Mapillary", destination: StopPhotoList.mapillary)
                        Link("CC BY-SA 4.0", destination: StopPhotoList.license)
                    }
                    .font(.footnote.weight(.semibold))
                }
                .padding(16)
            }
            .navigationTitle("Stop photo")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
        }
    }
}
