import SwiftUI

// The route picked in the search, shown as a bar: its badge, name, how many are out and how they are running, and
// the button that clears it (find-ui.mjs renderChip).
struct RouteBar: View {
    @ObservedObject var browse: BrowseModel
    @ObservedObject var live: LiveModel

    var body: some View {
        if let filter = browse.filter {
            HStack(spacing: 10) {
                RouteBadge(route: live.fleet?.routes[filter.id]
                           ?? Route(label: filter.label, name: filter.longName, isRail: false, colorKey: filter.colorKey))
                VStack(alignment: .leading, spacing: 2) {
                    Text(browse.routeName).font(.headline).lineLimit(2)
                    Text(browse.routeSummary(live.fleet)).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
                }
                Spacer(minLength: 0)
                Button("Clear") { browse.clearRoute() }
                    .buttonStyle(.bordered)
                    .frame(minHeight: 44)
                    .accessibilityHint("Show every route again")
            }
        }
    }
}

// What the website's settings keep, kept on the phone: colouring by delay, parked vehicles, combined badges,
// the version and what the app is showing, to copy into a bug report.
struct SettingsSheet: View {
    @ObservedObject var browse: BrowseModel
    @ObservedObject var live: LiveModel
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Toggle("Colour badges by delay", isOn: $browse.options.colourByDelay)
                    if browse.options.colourByDelay { legend }
                } footer: {
                    Text("Each bus badge takes the colour of how it is running instead of its route's colour.")
                }
                Section {
                    Toggle("Show vehicles parked at garages", isOn: $browse.options.showGarageVehicles)
                } footer: {
                    Text("Platte's yard is always one count on the map, whatever this says.")
                }
                Section {
                    Toggle("Combine overlapping badges", isOn: $browse.options.combineBadges)
                } footer: {
                    Text("Badges lying on top of each other become one, with the routes in it.")
                }
                MeetingSettingsRow()
                Section("About") {
                    LabeledContent("Version", value: DebugInfo.version)
                    Toggle("Debug information", isOn: $browse.options.showDebugInfo)
                    if browse.options.showDebugInfo {
                        let text = DebugInfo.text(live: live, browse: browse, now: Date().timeIntervalSince1970)
                        TimelineView(.periodic(from: .now, by: 1)) { clock in
                            LabeledContent("Vehicle feed", value: live.feedStatus(at: clock.date.timeIntervalSince1970).text)
                        }
                        Button("Refresh vehicles now") { live.refresh() }
                            .disabled(live.link == .example)
                        Text(text).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                        Button(copied ? "Copied" : "Copy") {
                            UIPasteboard.general.string = text
                            copied = true
                        }
                    }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    // The colours a badge takes, as the website's legend lists them.
    private var legend: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach([("On time", DelayBand.ontime), ("Late", DelayBand.late), ("Early", DelayBand.early)], id: \.0) { item in
                legendRow(item.0, DelayBand.hex(item.1))
            }
            legendRow("Not known", DelayBand.hex(nil))
        }
        .accessibilityElement(children: .combine)
    }

    private func legendRow(_ text: String, _ hex: (fill: String, ink: String)) -> some View {
        HStack(spacing: 10) {
            Text("12")
                .font(.footnote.weight(.heavy))
                .foregroundStyle(Color(uiColor: Paint.color(hex.ink)))
                .frame(width: 42, height: 24)
                .background(Color(uiColor: Paint.color(hex.fill)), in: Capsule())
            Text(text)
        }
    }
}
