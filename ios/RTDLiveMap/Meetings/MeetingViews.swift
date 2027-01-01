import SwiftUI
import UIKit

// The one slim banner over the map, the trip detail, and the Calendar trips screen in Settings.

struct MeetingBanner: View {
    @ObservedObject var hub: MeetingHub

    var body: some View {
        if let shown = hub.shown {
            TimelineView(.periodic(from: .now, by: 15)) { clock in
                MeetingBannerRow(hub: hub, text: hub.words.banner(shown, now: clock.date), hasTrip: shown.record.hasTrip, record: shown.record)
            }
        }
    }
}

private struct MeetingBannerRow: View {
    @ObservedObject var hub: MeetingHub
    let text: MeetingBannerText
    let hasTrip: Bool
    let record: MeetingPlanRecord
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if typeSize.isAccessibilitySize {
                // The largest text sizes: the badge and the two buttons have a row of their own, and the words get the whole width.
                HStack(spacing: 4) {
                    badge.accessibilityHidden(true)
                    Spacer(minLength: 0)
                    infoButton
                    closeButton
                }
                bannerButton(withBadge: false)
            } else {
                HStack(alignment: .top, spacing: 4) {
                    bannerButton(withBadge: true)
                    infoButton
                    closeButton
                }
            }
            if text.offersMaps {
                Button("Open in Apple Maps") { hub.openInAppleMaps(record) }
                    .buttonStyle(.bordered)
                    .font(.footnote)
                    .frame(minHeight: 44)
                    .padding(.bottom, 4)
            }
        }
        .padding(.horizontal, 12)
        .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 16))
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var badge: some View {
        if let label = text.routeLabel {
            RouteBadge(route: Route(label: label, name: "", isRail: text.routeIsRail, colorKey: label), compact: true)
        }
    }

    private func bannerButton(withBadge: Bool) -> some View {
        Button { hub.bannerTapped() } label: {
            HStack(alignment: .top, spacing: 10) {
                if withBadge { badge }
                VStack(alignment: .leading, spacing: 2) {
                    Text(text.headline)
                        .font(.subheadline.weight(.semibold))
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(text.detail)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(text.accessibility)
        .accessibilityHint(hasTrip ? "Shows the bus or stop on the map" : "Shows details")
    }

    private var infoButton: some View {
        Button { hub.showDetail = true } label: {
            Image(systemName: "info.circle").font(.title3).foregroundStyle(.secondary).frame(minWidth: 36, minHeight: 44)
        }
        .accessibilityLabel("Trip details")
    }

    private var closeButton: some View {
        Button { hub.dismissBanner() } label: {
            Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(.secondary).frame(minWidth: 36, minHeight: 44)
        }
        .accessibilityLabel("Close")
        .accessibilityHint("Hides this trip and its alert")
    }
}

struct MeetingDetailSheet: View {
    @ObservedObject var hub: MeetingHub
    let showOnMap: (MeetingPlanRecord) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let shown = hub.shown {
                    TimelineView(.periodic(from: .now, by: 15)) { clock in
                        let text = hub.words.banner(shown, now: clock.date)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(text.headline).font(.headline).fixedSize(horizontal: false, vertical: true)
                            Text(text.detail).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    if let event = hub.outcome.next, event.key == shown.record.eventKey {
                        Section("Event") {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(event.title).font(.body)
                                Text("Starts \(hub.words.stamp(event.start, from: hub.engine.now()))").font(.subheadline).foregroundStyle(.secondary)
                                if !event.placeName.isEmpty { Text(event.placeName).font(.subheadline).foregroundStyle(.secondary) }
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                    if let trip = shown.record.trip {
                        Section("Trip") {
                            ForEach(Array(hub.words.legLines(trip).enumerated()), id: \.offset) { _, line in
                                Label {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(line.text).fixedSize(horizontal: false, vertical: true)
                                        if let more = line.detail { Text(more).font(.caption).foregroundStyle(.secondary) }
                                    }
                                } icon: {
                                    Image(systemName: line.symbol).foregroundStyle(.tint)
                                }
                                .accessibilityElement(children: .combine)
                            }
                        }
                    }
                    Section {
                        if shown.record.hasTrip {
                            Button("Show on map") {
                                dismiss()
                                showOnMap(shown.record)
                            }
                        }
                        Button("Open in Apple Maps") { hub.openInAppleMaps(shown.record) }
                    } footer: {
                        Text("Apple Maps plans its own trip from where you are.")
                    }
                } else {
                    Text("No trip right now.").foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Trip to your event")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

struct MeetingSettingsRow: View {
    @Environment(\.meetings) private var meetings

    var body: some View {
        if let hub = meetings { MeetingSettingsRowContent(hub: hub) }
    }
}

private struct MeetingSettingsRowContent: View {
    @ObservedObject var hub: MeetingHub

    var body: some View {
        Section {
            NavigationLink {
                MeetingSettingsScreen(hub: hub)
            } label: {
                LabeledContent("Calendar trips", value: hub.enabled ? "On" : "Off")
            }
        } footer: {
            Text("Plans the bus or train to your next calendar event.")
        }
    }
}

struct MeetingSettingsScreen: View {
    @ObservedObject var hub: MeetingHub
    @Environment(\.scenePhase) private var phase

    static let privacy = "Your calendar stays on this iPhone. A trip is planned from just its start and end points, sent to this app's relay and RTD's planner, never the event itself; an address with no map pin is looked up in Apple Maps."

    private var switchOn: Binding<Bool> {
        Binding(get: { hub.enabled }, set: { hub.setEnabled($0) })
    }

    var body: some View {
        Form {
            Section {
                Toggle("Calendar trips", isOn: switchOn).disabled(hub.busy)
                if hub.access == .refused {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Calendar access is off for this app.").font(.subheadline)
                        Button("Open iOS Settings") { Self.openSystemSettings() }
                            .buttonStyle(.bordered)
                            .frame(minHeight: 44)
                    }
                }
            } footer: {
                Text(Self.privacy)
            }
            if hub.enabled {
                nextEvent
                if !hub.outcome.missing.isEmpty { missing }
                if hub.calendars.count > 1 { calendars }
                alert
            }
        }
        .navigationTitle("Calendar trips")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { hub.recheckPermissions() }
        .onChange(of: phase) { _, next in if next == .active { hub.recheckPermissions() } }
    }

    private var nextEvent: some View {
        Section("Next event") {
            if let next = hub.outcome.next {
                VStack(alignment: .leading, spacing: 2) {
                    Text(next.title.isEmpty ? "Untitled event" : next.title)
                    Text(next.placeName.isEmpty ? hub.words.stamp(next.start, from: hub.engine.now())
                                                 : "\(hub.words.stamp(next.start, from: hub.engine.now())) · \(next.placeName)")
                        .font(.subheadline).foregroundStyle(.secondary)
                    if hub.outcome.here { Text("You are already there.").font(.subheadline).foregroundStyle(.secondary) }
                }
                .accessibilityElement(children: .combine)
            } else {
                Text("No event with a place in the next 24 hours.").foregroundStyle(.secondary)
            }
            if hub.locationRefused {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Location is off for this app, so a trip can't start from where you are.").font(.subheadline)
                    Button("Open iOS Settings") { Self.openSystemSettings() }
                        .buttonStyle(.bordered)
                        .frame(minHeight: 44)
                }
            }
        }
    }

    private var missing: some View {
        Section {
            ForEach(hub.outcome.missing) { event in
                VStack(alignment: .leading, spacing: 2) {
                    Text(event.title.isEmpty ? "Untitled event" : event.title)
                    Text(hub.words.stamp(event.start, from: hub.engine.now())).font(.subheadline).foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            }
        } header: {
            Text("Couldn't find this place")
        } footer: {
            Text("Add a map pin or a full address to the event.")
        }
    }

    private var calendars: some View {
        Section("Calendars") {
            ForEach(hub.calendars) { calendar in
                Toggle(calendar.title, isOn: Binding(get: { hub.isIncluded(calendar) }, set: { hub.setIncluded(calendar, $0) }))
            }
        }
    }

    private var alert: some View {
        Section {
            Picker("Alert", selection: Binding(get: { hub.settings.leadMinutes }, set: { hub.setLead($0) })) {
                ForEach(MeetingSettings.leadChoices, id: \.self) { Text(MeetingWords.lead($0)).tag($0) }
            }
            Toggle("Show event names in alerts", isOn: Binding(get: { hub.settings.showNames }, set: { hub.setShowNames($0) }))
            if !hub.notificationsAllowed {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Notifications are off for this app, so there is no alert.").font(.subheadline)
                    Button("Open iOS Settings") { Self.openSystemSettings() }
                        .buttonStyle(.bordered)
                        .frame(minHeight: 44)
                }
            }
        } header: {
            Text("Time to leave")
        } footer: {
            Text("Event names are left out of alerts unless you turn this on, because alerts can show on the Lock Screen.")
        }
    }

    private static func openSystemSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }
}
