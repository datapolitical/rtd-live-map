import WidgetKit
import SwiftUI
import ActivityKit

// The Live Activity for "Will I make my connection?": the answer on the Lock Screen and in the Dynamic Island. The app
// updates it while it can run; nothing here reads the network or the location, which a Live Activity cannot do. When the
// system marks it old, or the app ends it because nothing will update it, it says "Not updated" and the last known times,
// never the answer it last gave. Tapping it opens the app on the two buses.
struct ConnectionLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ConnectionActivityAttributes.self) { context in
            ConnectionLockScreenView(info: context.attributes.info, state: context.state, isStale: context.isStale)
                .widgetURL(context.attributes.link)
        } dynamicIsland: { context in
            let info = context.attributes.info
            let text = ConnectionCardText.make(info: info, state: context.state, isStale: context.isStale, now: Date())
            return DynamicIsland {
                DynamicIslandExpandedRegion(.center) { ConnectionIslandCenter(text: text) }
                DynamicIslandExpandedRegion(.bottom) { ConnectionIslandLegs(text: text) }
            } compactLeading: {
                ConnectionBadge(route: info.theirsRoute, fill: info.theirsFill, ink: info.theirsInk, rail: info.theirsRail, compact: true)
            } compactTrailing: {
                ConnectionCompactTrailing(text: text)
            } minimal: {
                ConnectionBadge(route: info.theirsRoute, fill: info.theirsFill, ink: info.theirsInk, rail: info.theirsRail, compact: true)
            }
            .widgetURL(context.attributes.link)
            .keylineTint(Color(rideHex: info.theirsFill))
        }
    }
}
