import SwiftUI

// The "Will I make my connection?" cards, the button on a vehicle's card and the line in the search. The model is in
// ConnectionModel.swift and the words in ConnectionWords.swift. Dynamic Type up to the accessibility sizes (rows stack
// instead of cutting text off), 44-point targets, the answer first for VoiceOver, light and dark.

private struct ConnectionKey: EnvironmentKey {
    static let defaultValue: ConnectionModel? = nil
}

extension EnvironmentValues {
    // nil where the layer is not (previews, tests): the button and the search line are then not shown.
    var connection: ConnectionModel? {
        get { self[ConnectionKey.self] }
        set { self[ConnectionKey.self] = newValue }
    }
}

extension ConnectionTone {
    var color: Color { tint }
}

// The panel along the bottom while a connection is being picked or followed.
struct ConnectionCard: View {
    @ObservedObject var model: ConnectionModel
    var maxHeight: CGFloat = .infinity

    var body: some View {
        CappedScroll(limit: maxHeight) {
            VStack(alignment: .leading, spacing: 10) {
                switch model.stage {
                case .idle: EmptyView()
                case .mine: ConnectionMineStage(model: model)
                case .theirs: ConnectionTheirsStage(model: model)
                case .watch: ConnectionWatchStage(model: model)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct ConnectionHead: View {
    let title: String
    let sub: String
    let close: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline).accessibilityAddTraits(.isHeader)
                if !sub.isEmpty { Text(sub).font(.subheadline).foregroundStyle(.secondary) }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            CloseButton(close: close)
        }
    }
}

// A line of a list: the route's badge, what it is, and (when there is one) how it stands.
private struct ConnectionRow: View {
    let route: Route
    let title: String
    let detail: String
    var trailing = ""
    var trailingColor = Color.secondary
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 4) {
                    RouteBadge(route: route, compact: true)
                    text
                    if !trailing.isEmpty { Text(trailing).font(.subheadline.weight(.semibold)).foregroundStyle(trailingColor) }
                }
            } else {
                HStack(spacing: 10) {
                    RouteBadge(route: route, compact: true)
                    text
                    Spacer(minLength: 8)
                    if !trailing.isEmpty {
                        Text(trailing).font(.subheadline.weight(.semibold)).foregroundStyle(trailingColor).multilineTextAlignment(.trailing)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var text: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.body.weight(.semibold)).foregroundStyle(.primary)
            if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(.secondary) }
        }
        .fixedSize(horizontal: false, vertical: true)
        .multilineTextAlignment(.leading)
    }
}

private struct ConnectionMineStage: View {
    @ObservedObject var model: ConnectionModel

    var body: some View {
        ConnectionHead(title: ConnectionWords.mineTitle, sub: ConnectionWords.mineSub(near: !model.near.isEmpty, located: model.located),
                       close: { model.close() })
        if !model.notice.isEmpty { Text(model.notice).font(.footnote).foregroundStyle(.orange) }
        ForEach(model.near, id: \.id) { vehicle in
            Button { model.chooseMine(vehicle) } label: {
                ConnectionRow(route: model.route(vehicle.line),
                              title: Connection.destinationLabel(vehicle).isEmpty ? "Route \(vehicle.line)" : Connection.destinationLabel(vehicle),
                              detail: ConnectionWords.mineRowSub(vehicle))
            }
            .buttonStyle(.plain)
        }
    }
}

private struct ConnectionTheirsStage: View {
    @ObservedObject var model: ConnectionModel

    var body: some View {
        if let mine = model.mine {
            ConnectionHead(title: ConnectionWords.theirsTitle, sub: ConnectionWords.theirsSub(mine: mine, guessed: model.guessed),
                           close: { model.close() })
            if model.guessed {
                Button { model.notYours() } label: {
                    Text("Not your bus?").font(.subheadline.weight(.semibold)).frame(minHeight: 44, alignment: .leading)
                }
            }
            if model.routes.count > 1 { chips }
            if !model.notice.isEmpty { Text(model.notice).font(.footnote).foregroundStyle(.orange) }
            if let note = ConnectionWords.theirsNote(model.list, route: model.route) {
                Text(note).font(.subheadline).foregroundStyle(.secondary)
            } else if case .groups(let groups) = model.list {
                ForEach(ConnectionWords.rows(groups, route: model.route), id: \.trip) { row in
                    Button { model.pick(trip: row.trip) } label: {
                        ConnectionRow(route: model.route(row.route), title: row.head, detail: row.when, trailing: row.left,
                                      trailingColor: row.long ? Color.secondary : row.tone.color)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var chips: some View {
        FlowLayout(spacing: 8) {
            ForEach(model.routes, id: \.self) { name in
                Button { model.chooseRoute(name) } label: {
                    RouteBadge(route: model.route(name), compact: true)
                        .padding(2)
                        .overlay(Capsule().stroke(Color.accentColor, lineWidth: model.route == name ? 3 : 0))
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(model.route == name ? .isSelected : [])
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Routes ahead")
    }
}

private struct ConnectionWatchStage: View {
    @ObservedObject var model: ConnectionModel
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if let pair = model.pair, let now = model.now {
            let card = ConnectionWords.watch(pair: pair, now: now, next: model.next, reporting: model.reporting,
                                             late: model.late, moved: model.moved)
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(card.word).font(.title2.weight(.heavy)).foregroundStyle(card.tone.color)
                    if !card.sub.isEmpty {
                        Text(card.sub).font(.title3.weight(.semibold)).foregroundStyle(card.dimmed ? Color.secondary : Color.primary)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
                .accessibilitySortPriority(10)
                Spacer(minLength: 0)
                CloseButton { model.close() }
            }
            if !card.legs.isEmpty {
                Divider()
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(card.legs.enumerated()), id: \.offset) { _, leg in
                        legRow(leg)
                    }
                }
                .opacity(card.dimmed ? 0.55 : 1)
                Divider()
            }
            FlowLayout(spacing: 8) {
                if let label = card.nextLabel {
                    footButton(label) { if let upcoming = model.next { model.followNext(upcoming) } }
                }
                if card.showBoth { footButton("Show both") { model.showBoth() } }
                footButton("Change") { model.change() }
            }
            if let note = model.cardNote { Text(note).font(.footnote).foregroundStyle(.secondary) }
            if model.cardOffer { offerRow }
        }
    }

    // No card on the Lock Screen and one could be: one short line and the button that puts it up.
    @ViewBuilder private var offerRow: some View {
        let words = Text("Not on your Lock Screen.").font(.footnote).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 6) {
                words
                footButton("Show it") { model.showOnLockScreen() }
            }
        } else {
            HStack(spacing: 10) {
                words
                footButton("Show it") { model.showOnLockScreen() }
                Spacer(minLength: 0)
            }
        }
    }

    private func footButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.subheadline.weight(.semibold))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 14).padding(.vertical, 6)
                .frame(minHeight: 44)
                .overlay(Capsule().stroke(Color.secondary, lineWidth: 1))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private func legRow(_ leg: WatchLeg) -> some View {
        let words = VStack(alignment: .leading, spacing: 2) {
            Text(leg.what).font(.body).foregroundStyle(.primary)
            if !leg.more.isEmpty { Text(leg.more).font(.subheadline).foregroundStyle(.secondary) }
        }
        .fixedSize(horizontal: false, vertical: true)
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 4) {
                RouteBadge(route: model.route(leg.route), compact: true)
                words
                Text(leg.time).font(.title3.weight(.bold)).monospacedDigit()
            }
            .accessibilityElement(children: .combine)
        } else {
            HStack(spacing: 10) {
                RouteBadge(route: model.route(leg.route), compact: true)
                words
                Spacer(minLength: 8)
                Text(leg.time).font(.headline).monospacedDigit()
            }
            .frame(minHeight: 44)
            .accessibilityElement(children: .combine)
        }
    }
}

// The button on a vehicle's card: "I'm on this one."
struct ConnectionButton: View {
    @Environment(\.connection) private var connection
    let item: Vehicle
    let rail: Bool

    var body: some View {
        if let connection {
            Button { connection.begin(with: item) } label: {
                Image(systemName: "arrow.left.arrow.right").font(.title3).frame(width: 44, height: 44)
            }
            .accessibilityLabel("I'm on this \(rail ? "train" : "bus"). Will I make my connection?")
            .accessibilityHint("Pick the bus you want to catch")
        }
    }
}

// The one line in the search while nothing is typed.
struct ConnectionSearchRow: View {
    @Environment(\.connection) private var connection
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if let connection {
            Button {
                connection.begin()
                dismiss()
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "arrow.left.arrow.right").foregroundStyle(.tint)
                    Text("On a bus? Will I make my connection?").foregroundStyle(.primary)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
                }
                .frame(minHeight: 44)
            }
        }
    }
}

// While the pair is followed the map shows only the two buses: the buttons that are for the rest of the map go away.
private struct HiddenForConnection: ViewModifier {
    @ObservedObject var connection: ConnectionModel

    func body(content: Content) -> some View {
        content
            .opacity(connection.focusing ? 0 : 1)
            .allowsHitTesting(!connection.focusing)
            .accessibilityHidden(connection.focusing)
    }
}

extension View {
    func hiddenFor(_ connection: ConnectionModel) -> some View { modifier(HiddenForConnection(connection: connection)) }
}
