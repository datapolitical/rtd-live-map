import SwiftUI

struct SearchSheet: View {
    @ObservedObject var model: LiveModel
    let members: Set<String>?
    let pick: (String) -> Void
    let filter: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func results(_ fleet: Fleet) -> [Vehicle] {
        fleet.inService.filter { item in
            if let members, !members.contains(item.id) { return false }
            return term.isEmpty || item.id.localizedCaseInsensitiveContains(term)
                || item.line.localizedCaseInsensitiveContains(term)
                || item.destination.localizedCaseInsensitiveContains(term)
                || fleet.route(item.line).label.localizedCaseInsensitiveContains(term)
                || fleet.route(item.line).name.localizedCaseInsensitiveContains(term)
        }.sorted { a, b in
            if (a.id == term) != (b.id == term) { return a.id == term }
            return a.id.localizedStandardCompare(b.id) == .orderedAscending
        }
    }

    var body: some View {
        NavigationStack {
            Group {
                if let fleet = model.fleet {
                    let vehicles = results(fleet)
                    let lines = Dictionary(grouping: vehicles.filter { !$0.line.isEmpty }, by: \.line)
                    let keys = lines.keys.sorted { a, b in
                        let x = fleet.route(a).label, y = fleet.route(b).label
                        let exact = x.caseInsensitiveCompare(term) == .orderedSame
                        if exact != (y.caseInsensitiveCompare(term) == .orderedSame) { return exact }
                        return x.localizedStandardCompare(y) == .orderedAscending
                    }
                    if vehicles.isEmpty {
                        ContentUnavailableView.search(text: query)
                    } else {
                        List {
                            if members == nil, !keys.isEmpty, !vehicles.contains(where: { $0.id == term }) {
                                Section("Routes") {
                                    ForEach(keys, id: \.self) { id in
                                        let route = fleet.route(id)
                                        Button { filter(id); dismiss() } label: {
                                            HStack {
                                                RouteBadge(route: route)
                                                Text(route.name.isEmpty ? "Route \(route.label)" : route.name)
                                                    .foregroundStyle(.primary)
                                                Spacer()
                                                Image(systemName: "map")
                                            }
                                        }.buttonStyle(.plain)
                                    }
                                }
                            }
                            Section("Vehicles") {
                                ForEach(vehicles) { item in
                                    Button { pick(item.id); dismiss() } label: {
                                        HStack {
                                            RouteBadge(route: fleet.route(item.line), guess: item.isGuess)
                                            VStack(alignment: .leading) {
                                                Text("Vehicle \(item.id)").font(.headline)
                                                if !item.destination.isEmpty {
                                                    Text(item.destination).foregroundStyle(.secondary)
                                                }
                                                if item.isGuess { Text("Likely route").font(.caption).foregroundStyle(.orange) }
                                            }
                                            Spacer()
                                            Image(systemName: "scope").foregroundStyle(.tint)
                                        }
                                    }.buttonStyle(.plain)
                                }
                            }
                        }
                        .listStyle(.plain)
                    }
                } else {
                    ContentUnavailableView("Waiting for vehicles", systemImage: "bus",
                                           description: Text("Routes will appear when RTD sends positions."))
                }
            }
            .navigationTitle(members == nil ? "Find a ride" : "Vehicles here")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
            .searchable(text: $query, prompt: "Route, destination or fleet number")
            .autocorrectionDisabled()
        }
    }
}
