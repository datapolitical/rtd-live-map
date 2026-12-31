import WidgetKit
import SwiftUI
import AppIntents

// A widget for one stop the rider picks: the next predicted times there. It shares nothing with the app (no App
// Group, so it works when the app is re-signed with a free Apple account): it carries its own copy of the stop
// list and asks the relay's stop feed for itself. Nothing about the rider is sent: only public stop ids. When the
// feed is old the widget says so and stops counting down.

// MARK: The stop list shipped inside the widget

struct StopPlace {
    let index: Int
    let name: String
    let ids: [String]
    let routes: [String]
}

enum StopList {
    static let all: [StopPlace] = {
        guard let url = Bundle.main.url(forResource: "stops", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let top = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let names = top["names"] as? [String], let places = top["places"] as? [[Any]],
              let routeNames = top["routes"] as? [String] else { return [] }
        var ids = [Int: Set<String>]()
        var routes = [Int: Set<String>]()
        for place in places where place.count >= 6 {
            guard let index = place[0] as? Int, names.indices.contains(index) else { continue }
            ids[index, default: []].formUnion((place[4] as? [String]) ?? [])
            for route in (place[5] as? [Int]) ?? [] where routeNames.indices.contains(route) {
                routes[index, default: []].insert(routeNames[route])
            }
        }
        return ids.keys.sorted().map { index in
            StopPlace(index: index, name: names[index], ids: Array(ids[index] ?? []).sorted(),
                      routes: Array(routes[index] ?? []).sorted { $0.localizedStandardCompare($1) == .orderedAscending })
        }
    }()
}

struct StopChoice: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(name: "Stop")
    static let defaultQuery = StopQuery()

    var id: String
    var name: String
    var routes: String

    var displayRepresentation: DisplayRepresentation {
        if routes.isEmpty { return DisplayRepresentation(title: "\(name)") }
        return DisplayRepresentation(title: "\(name)", subtitle: "Routes \(routes)")
    }

    init(_ place: StopPlace) {
        id = String(place.index)
        name = place.name
        routes = place.routes.prefix(6).joined(separator: ", ")
    }
}

struct StopQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [StopChoice] {
        StopList.all.filter { identifiers.contains(String($0.index)) }.map(StopChoice.init)
    }

    func entities(matching string: String) async throws -> [StopChoice] {
        let words = string.lowercased().split(separator: " ").map(String.init)
        guard !words.isEmpty else { return [] }
        return StopList.all.filter { place in
            let name = place.name.lowercased()
            return words.allSatisfy { name.contains($0) }
        }
        .prefix(30).map(StopChoice.init)
    }

    func suggestedEntities() async throws -> [StopChoice] { [] }
}

struct ChooseStop: WidgetConfigurationIntent {
    static let title: LocalizedStringResource = "Stop"
    static let description = IntentDescription("The stop whose next times the widget shows.")

    @Parameter(title: "Stop")
    var stop: StopChoice?
}

// MARK: Asking the relay

struct NextTime: Hashable {
    let route: String
    let time: Date
}

struct StopFeedResult {
    let times: [NextTime]
    let observed: Date      // the older of the relay's answer and RTD's own feed
}

enum StopFeed {
    static let address = URL(string: "wss://live.chrisfnicholson.com/live/stream?for=card")!

    static func fetch(ids: [String]) async -> StopFeedResult? {
        let watch = Array(ids.prefix(40))
        guard !watch.isEmpty,
              let ask = try? JSONSerialization.data(withJSONObject: ["watch": watch, "alerts": false] as [String: Any])
        else { return nil }
        let session = URLSession(configuration: .ephemeral)
        let socket = session.webSocketTask(with: address)
        socket.resume()
        defer {
            socket.cancel(with: .goingAway, reason: nil)
            session.invalidateAndCancel()
        }
        do {
            try await socket.send(.string(String(decoding: ask, as: UTF8.self)))
            return try await withThrowingTaskGroup(of: StopFeedResult?.self) { group in
                group.addTask {
                    while !Task.isCancelled {
                        let data: Data
                        switch try await socket.receive() {
                        case .data(let bytes): data = bytes
                        case .string(let text): data = Data(text.utf8)
                        @unknown default: return nil
                        }
                        if let answer = decode(data) { return answer }
                    }
                    return nil
                }
                group.addTask {
                    try await Task.sleep(for: .seconds(8))
                    return nil
                }
                let first = try await group.next() ?? nil
                group.cancelAll()
                return first
            }
        } catch {
            return nil
        }
    }

    // { kind: "stops", at: ms, feed: s, stops: { id: { times: [[trip, seconds, route]] } } }
    static func decode(_ data: Data) -> StopFeedResult? {
        guard let top = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              top["kind"] as? String == "stops", top["problem"] == nil,
              let at = (top["at"] as? NSNumber)?.doubleValue, at.isFinite,
              let stops = top["stops"] as? [String: Any] else { return nil }
        var times = Set<NextTime>()
        for value in stops.values {
            guard let stop = value as? [String: Any] else { continue }
            for row in stop["times"] as? [[Any]] ?? [] {
                guard row.count >= 2, let seconds = (row[1] as? NSNumber)?.doubleValue, seconds.isFinite else { continue }
                times.insert(NextTime(route: row.count > 2 ? (row[2] as? String ?? "") : "", time: Date(timeIntervalSince1970: seconds)))
            }
        }
        let observed = min(at / 1000, (top["feed"] as? NSNumber)?.doubleValue ?? at / 1000)
        return StopFeedResult(times: times.sorted { $0.time < $1.time }, observed: Date(timeIntervalSince1970: observed))
    }
}

// MARK: The widget

struct StopEntry: TimelineEntry {
    let date: Date
    let stop: StopChoice?
    let times: [NextTime]
    let observed: Date?
    let failed: Bool

    static let freshSeconds: TimeInterval = 120

    // Current only while the feed's own time is within two minutes of this entry's moment.
    var current: Bool {
        guard let observed else { return false }
        let age = date.timeIntervalSince(observed)
        return age >= -60 && age <= Self.freshSeconds
    }

    var upcoming: [NextTime] { times.filter { $0.time > (current ? date : observed ?? date).addingTimeInterval(-1) }.prefix(3).map { $0 } }
}

struct StopProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> StopEntry {
        StopEntry(date: Date(), stop: nil, times: [], observed: nil, failed: false)
    }

    func snapshot(for configuration: ChooseStop, in context: Context) async -> StopEntry {
        if context.isPreview {
            let now = Date()
            let stop = StopChoice(StopPlace(index: 0, name: "Colfax & Speer", ids: [], routes: ["15", "15L"]))
            return StopEntry(date: now, stop: stop, observed: now.addingTimeInterval(-10), failed: false, sample: true)
        }
        return await load(configuration)[0]
    }

    func timeline(for configuration: ChooseStop, in context: Context) async -> Timeline<StopEntry> {
        let entries = await load(configuration)
        return Timeline(entries: entries, policy: .after(Date().addingTimeInterval(5 * 60)))
    }

    // One entry for now, and one for the moment the data turns old, so the words change by themselves.
    private func load(_ configuration: ChooseStop) async -> [StopEntry] {
        let now = Date()
        guard let choice = configuration.stop, let place = StopList.all.first(where: { String($0.index) == choice.id }) else {
            return [StopEntry(date: now, stop: nil, times: [], observed: nil, failed: false)]
        }
        guard let result = await StopFeed.fetch(ids: place.ids) else {
            return [StopEntry(date: now, stop: choice, times: [], observed: nil, failed: true)]
        }
        let turnsOld = result.observed.addingTimeInterval(StopEntry.freshSeconds + 1)
        // One entry for now, one as each of the next times passes (so a bus that has gone is not counted down to),
        // and one for the moment the data turns old, so the words change by themselves.
        var moments = [now]
        for next in result.times.prefix(4) where next.time > now && next.time < turnsOld { moments.append(next.time) }
        if turnsOld > now { moments.append(turnsOld) }
        return moments.map { StopEntry(date: $0, stop: choice, times: result.times, observed: result.observed, failed: false) }
    }
}

extension StopEntry {
    init(date: Date, stop: StopChoice?, observed: Date, failed: Bool, sample: Bool) {
        let times = [NextTime(route: "15", time: date.addingTimeInterval(4 * 60)),
                     NextTime(route: "15L", time: date.addingTimeInterval(11 * 60)),
                     NextTime(route: "15", time: date.addingTimeInterval(19 * 60))]
        self.init(date: date, stop: stop, times: times, observed: observed, failed: failed)
    }
}

enum WidgetColors {
    static let table: [String: [String]] = {
        guard let url = Bundle.main.url(forResource: "RouteColors", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let result = try? JSONDecoder().decode([String: [String]].self, from: data) else { return [:] }
        return result
    }()

    static func colors(for route: String) -> (fill: Color, ink: Color) {
        let pair = table[route] ?? table[route.uppercased()]
        return (Color(rideHex: pair?.first ?? "E1BC86"), Color(rideHex: pair?.last ?? "0B0A09"))
    }
}

struct StopWidgetView: View {
    let entry: StopEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        switch family {
        case .accessoryInline: inline
        case .accessoryRectangular: rectangular
        default: homeScreen
        }
    }

    private var stopName: String { entry.stop?.name ?? "Choose a stop" }

    private var status: String {
        if entry.stop == nil { return "Touch and hold the widget, then choose a stop." }
        if entry.failed { return "Could not reach RTD. Nothing to show." }
        if !entry.current, let observed = entry.observed { return "Not updated. Last known as of \(Denver.clock(observed))." }
        if entry.upcoming.isEmpty { return "No predicted times right now." }
        return ""
    }

    private var inline: some View {
        Group {
            if entry.current, let next = entry.upcoming.first {
                Text("\(next.route) ") + Text(next.time, style: .timer)
            } else {
                Text("RTD: not updated")
            }
        }
    }

    private var rectangular: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(stopName).font(.headline).lineLimit(1)
            if entry.stop != nil, !entry.failed, !entry.upcoming.isEmpty {
                ForEach(Array(entry.upcoming.prefix(2).enumerated()), id: \.offset) { _, item in row(item, compact: true) }
                if !entry.current { Text("Not updated").font(.caption2) }
            } else {
                Text(status).font(.caption).lineLimit(3)
            }
        }
    }

    private var homeScreen: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(stopName).font(.headline).lineLimit(2)
            ForEach(Array(entry.upcoming.enumerated()), id: \.offset) { _, item in row(item, compact: false) }
            if !status.isEmpty { Text(status).font(.footnote).foregroundStyle(.secondary) }
            Spacer(minLength: 0)
            if entry.current, let observed = entry.observed {
                Text("Updated \(Denver.clock(observed))").font(.caption2).foregroundStyle(.secondary)
            }
        }
    }

    private func row(_ item: NextTime, compact: Bool) -> some View {
        let colors = WidgetColors.colors(for: item.route)
        return HStack(spacing: 8) {
            Text(item.route.isEmpty ? "?" : item.route).font(.caption.weight(.heavy)).foregroundStyle(colors.ink)
                .padding(.horizontal, 6).frame(minWidth: 28, minHeight: 20)
                .background(colors.fill, in: RoundedRectangle(cornerRadius: 10))
            if entry.current {
                Text(item.time, style: .timer).monospacedDigit().font(compact ? .subheadline : .title3.weight(.semibold))
            } else {
                Text("Last known " + Denver.clock(item.time)).font(.footnote)
            }
            Spacer(minLength: 0)
            if entry.current && !compact { Text(Denver.clock(item.time)).font(.footnote).foregroundStyle(.secondary) }
        }
    }
}

struct StopWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "RTDStopTimes", intent: ChooseStop.self, provider: StopProvider()) { entry in
            StopWidgetView(entry: entry)
                .containerBackground(.fill.tertiary, for: .widget)
        }
        .configurationDisplayName("Next times at a stop")
        .description("The next predicted times at one stop. It says so when RTD's data is old.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryInline])
    }
}
