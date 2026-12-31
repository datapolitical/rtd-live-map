import SwiftUI
import UniformTypeIdentifiers
import UserNotifications

// MARK: Usual trips

struct TripsScreen: View {
    @ObservedObject var hub: RidesHub

    var body: some View {
        List {
            if !hub.settings.learnTrips {
                Section {
                    Text("Usual trips are off. Turn on \u{201C}Learn my usual trips\u{201D} in Trip suggestions and alerts, and mark a few rides.")
                        .foregroundStyle(.secondary)
                    NavigationLink(value: RidesPage.settings) { Text("Trip suggestions and alerts") }
                }
            } else {
                let today = hub.candidatesToday()
                Section {
                    if today.isEmpty {
                        Text("No usual trips for today yet. The app learns a trip once you have ridden it on a few different days.")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(today) { candidate in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 10) {
                                RouteBadge(route: Route(label: candidate.trip.routeLabel, name: "", isRail: false, colorKey: candidate.trip.colorKey))
                                VStack(alignment: .leading, spacing: 2) {
                                    Text("\(Denver.clock(minutes: candidate.trip.minuteOfDay)) · \(candidate.trip.stopName)").font(.headline)
                                    if !candidate.trip.destination.isEmpty {
                                        Text("Going to \(candidate.trip.destination)").font(.subheadline).foregroundStyle(.secondary)
                                    }
                                }
                            }
                            Text(candidate.why).font(.footnote).foregroundStyle(.secondary)
                            HStack {
                                Button("Open") { hub.openTrip(candidate) }.buttonStyle(.bordered)
                                Button("Not today") { hub.notToday(candidate) }.buttonStyle(.bordered)
                                Menu {
                                    Button("Stop suggesting this trip", role: .destructive) { hub.stopSuggesting(candidate) }
                                } label: {
                                    Image(systemName: "ellipsis.circle").font(.title3).frame(width: 44, height: 44)
                                }
                            }
                            .font(.footnote)
                        }
                        .padding(.vertical, 4)
                    }
                } header: {
                    Text("Today")
                } footer: {
                    Text("Learned on this iPhone from the rides you marked. They never leave it.")
                }
                if !hub.store.blocked.isEmpty {
                    Section("Not suggested") {
                        ForEach(Array(hub.store.blocked.enumerated()), id: \.offset) { _, blocked in
                            HStack {
                                Text("\(blocked.key.route) around \(Denver.clock(minutes: blocked.minuteOfDay))")
                                Spacer()
                                Button("Suggest again") { hub.store.unblock(blocked) }.font(.footnote)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Usual trips")
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: Settings

struct RidesSettingsScreen: View {
    @ObservedObject var hub: RidesHub
    var scrollTo: String? = nil     // the id of a row to bring into view when the page opens (the screenshots use it)
    @Environment(\.scenePhase) private var phase
    @State private var now = Date()
    @State private var notifications = UNAuthorizationStatus.notDetermined
    @State private var confirmErase = false
    @State private var choosing = false
    @State private var confirmRemove = false
    @State private var showFormat = false

    private func clockBinding(_ keyPath: WritableKeyPath<AlertSettings, Int>) -> Binding<Date> {
        Binding(get: { Denver.date(on: Date(), minuteOfDay: hub.settings[keyPath: keyPath]) },
                set: { hub.settings[keyPath: keyPath] = Denver.minuteOfDay($0) })
    }

    private var locationNote: String? {
        if hub.location.refused { return "Location is turned off for this app in Settings, so this cannot work." }
        return nil
    }

    // The row the trip list ends above: the page can be opened scrolled to it, so the list shows in a screenshot.
    static let afterTripAlerts = "afterTripAlerts"

    var body: some View {
        ScrollViewReader { proxy in
            form
                .task {
                    guard let scrollTo else { return }
                    try? await Task.sleep(for: .milliseconds(400))
                    proxy.scrollTo(scrollTo, anchor: .bottom)
                }
        }
    }

    private var form: some View {
        Form {
            Section {
                Toggle("Keep my rides on this iPhone", isOn: $hub.settings.keepRides)
            } header: {
                Text("Rides")
            } footer: {
                Text("Off until you turn it on. Rides are stored only on this iPhone, with the strongest file protection iOS offers, and left out of backups. They are never sent anywhere.")
            }

            Section {
                HStack(spacing: 0) {
                    Button { choosing = true } label: {
                        Text(ImportWords.sectionTitle)
                            .multilineTextAlignment(.leading)
                            .padding(.vertical, 8)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    Button { showFormat = true } label: {
                        Image(systemName: "info.circle")
                            .imageScale(.large)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(ImportWords.infoButtonLabel)
                }
                // The row is as tall as its 44 point buttons and no taller; the icon sits where a switch would.
                .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 0, trailing: 9))
                Button(ImportWords.removeTitle, role: .destructive) { confirmRemove = true }
                    .disabled(hub.store.book.importedCount == 0)
            } header: {
                Text(ImportWords.sectionTitle)
            } footer: {
                Text(ImportWords.settingsFooter(imported: hub.store.book.importedCount))
            }

            Section {
                Toggle("Learn my usual trips", isOn: $hub.settings.learnTrips).disabled(!hub.settings.keepRides)
                Toggle("Suggest recording a ride", isOn: $hub.settings.suggestRides).disabled(!hub.settings.keepRides)
            } header: {
                Text("Suggestions")
            } footer: {
                Text(suggestionsFooter)
            }

            Section {
                Toggle("Notify me about my usual trips", isOn: $hub.settings.notifications).disabled(!hub.settings.learnTrips)
                Toggle("Start Live Activities for usual trips", isOn: $hub.settings.automaticActivities).disabled(!hub.settings.learnTrips)
                Toggle("Check in the background", isOn: $hub.settings.backgroundChecks)
                    .disabled(!hub.settings.notifications)
            } header: {
                Text("Alerts")
            } footer: {
                Text(alertsFooter)
            }

            if hub.settings.notifications { tripAlertList }

            Section {
                DatePicker("Quiet from", selection: clockBinding(\.quietStart), displayedComponents: .hourAndMinute)
                    .environment(\.timeZone, Denver.calendar.timeZone)
                    .id(Self.afterTripAlerts)
                DatePicker("Quiet until", selection: clockBinding(\.quietEnd), displayedComponents: .hourAndMinute)
                    .environment(\.timeZone, Denver.calendar.timeZone)
                Stepper("A delay counts from \(hub.settings.delayMinutes) min", value: $hub.settings.delayMinutes, in: 2...20)
            } header: {
                Text("Quiet hours and delays (Denver time)")
            }

            Section {
                Button("Delete all rides and usual trips", role: .destructive) { confirmErase = true }
            } footer: {
                Text("Removes every ride, every learned trip and the alert plan from this iPhone. It cannot be undone.")
            }
        }
        .navigationTitle("Trip suggestions and alerts")
        .navigationBarTitleDisplayMode(.inline)
        .task { notifications = await AlertNotifier.status() }
        .task {
            // The list is worked out from the clock: it moves on at midnight, and when a trip's checking time is over.
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
                now = Date()
            }
        }
        .onChange(of: phase) { _, next in if next == .active { now = Date() } }
        .confirmationDialog("Delete everything the app kept about your rides?", isPresented: $confirmErase, titleVisibility: .visible) {
            Button("Delete everything", role: .destructive) { hub.eraseEverything() }
            Button("Cancel", role: .cancel) {}
        }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.commaSeparatedText, .plainText, .data]) { result in
            switch result {
            case .success(let url): hub.receiveFile(url, fromAnotherApp: false)
            case .failure: hub.importFailed()
            }
        }
        .sheet(isPresented: $showFormat) { FileFormatSheet() }
        .confirmationDialog("Remove the imported rides?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Remove \(ImportWords.rides(hub.store.book.importedCount))", role: .destructive) { hub.removeImported() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(ImportWords.removeMessage)
        }
    }

    // The trips the app will check for alerts and when, so "notify me" is never a mystery. It reads the plan the checks
    // themselves run on (TripCheck.watched), so what is listed here is what is checked.
    @ViewBuilder private var tripAlertList: some View {
        let watched = hub.watchedTrips(now: now)
        let checking = TripAlertWords.checking(notificationsDenied: notifications == .denied,
                                               backgroundChecks: hub.settings.backgroundChecks, locationAlways: hub.location.always)
        Section {
            if watched.isEmpty {
                Text(TripAlertWords.empty(TripAlertWords.emptyReason(learnTrips: hub.settings.learnTrips, trips: hub.trips)))
                    .foregroundStyle(.secondary)
            }
            ForEach(watched) { item in
                WatchedTripRow(item: item, settings: hub.settings)
            }
        } header: {
            Text(TripAlertWords.header)
        } footer: {
            if !watched.isEmpty { Text(TripAlertWords.footer(delayMinutes: hub.settings.delayMinutes, checking: checking)) }
        }
    }

    private var suggestionsFooter: String {
        let usual = "A usual trip is one you took on several different days at about the same time. When the app opens near that time it can show the trip. It never moves the map once you have started using it."
        let suggest = "Suggesting a ride uses your location only while the app is open, to notice when you are riding along with one vehicle. It asks first and saves nothing until you say yes."
        return [usual, suggest, locationNote ?? ""].filter { !$0.isEmpty }.joined(separator: " ")
    }

    private var alertsFooter: String {
        let notify = "Notifications tell you when a delay changes when to leave, when RTD's feed lists your trip as canceled, or when a sooner bus is coming. If the feed is old or silent the app says nothing: it never guesses that a trip is canceled or on time."
        let activities = "Live Activities start by themselves on iOS 26 while the app is open; on earlier versions the app starts one when you open it near the trip."
        let background = "Background checks need location set to Always. The app then watches only for you arriving near stops you usually board at, and for large moves. Your location stays on this iPhone."
        return [notify, activities, background, notificationNote].filter { !$0.isEmpty }.joined(separator: " ")
    }

    private var notificationNote: String {
        switch notifications {
        case .denied: return "Notifications are turned off for this app in Settings."
        default: return ""
        }
    }
}

// One trip the app will check: its route, its usual time and kind of day, its stop, and when the next check is. VoiceOver
// reads the whole row as one thing.
private struct WatchedTripRow: View {
    let item: WatchedTrip
    let settings: AlertSettings

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            RouteBadge(route: Route(label: item.trip.routeLabel, name: "", isRail: false, colorKey: item.trip.colorKey))
            VStack(alignment: .leading, spacing: 3) {
                Text(TripAlertWords.usual(item.trip)).font(.headline)
                Text(item.trip.stopName).font(.subheadline).foregroundStyle(.secondary)
                Text(TripAlertWords.line(for: item, settings: settings)).font(.footnote).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }
}

// MARK: Diagnostics

struct DiagnosticsScreen: View {
    @ObservedObject var hub: RidesHub
    @ObservedObject var model: LiveModel

    private func feedText(_ now: TimeInterval) -> String {
        let link: String
        switch model.link {
        case .starting: link = "starting"
        case .connected: link = "connected"
        case .waiting: link = "waiting for RTD"
        case .retrying: link = "reconnecting"
        case .incompatible: link = "app update required"
        case .example: link = "sample vehicles"
        }
        let age = model.fleet?.age(at: now).map { "fleet \($0) s old" } ?? "no fleet yet"
        return link + ", " + age
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { clock in
            let now = clock.date.timeIntervalSince1970
            let age = model.selected?.age(at: now)
            let note = model.selected == nil ? "none selected" : "no report time"
            let text = hub.diagnostics.report(feed: feedText(now), selectedAge: age, selectedNote: note)
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(text).font(.footnote.monospaced()).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    HStack {
                        Button("Copy") { UIPasteboard.general.string = text }.buttonStyle(.borderedProminent)
                        ShareLink(item: text) { Text("Share") }.buttonStyle(.bordered)
                    }
                }
                .padding()
            }
        }
        .navigationTitle("Diagnostics")
        .navigationBarTitleDisplayMode(.inline)
    }
}
