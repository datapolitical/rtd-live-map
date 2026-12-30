import WidgetKit
import SwiftUI
import ActivityKit

@main
struct RTDLiveMapWidgetsBundle: WidgetBundle {
    var body: some Widget {
        RideLiveActivity()
        StopWidget()
    }
}

// The Live Activity the rider starts from a vehicle's card. The app updates it while it can run; nothing here
// reads the network or the location, which a Live Activity cannot do. Old data is worded as old (see
// RideActivityDisplay), never shown as current.
struct RideLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: RideActivityAttributes.self) { context in
            RideLockScreenView(info: context.attributes.info, state: context.state, isStale: context.isStale)
                .widgetURL(context.attributes.link)
        } dynamicIsland: { context in
            let info = context.attributes.info
            let display = RideActivityDisplay.make(context.state, isStale: context.isStale, now: Date())
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { RideBadgeSmall(info: info) }
                DynamicIslandExpandedRegion(.trailing) {
                    RideCountdown(display: display, now: Date(), size: .title3.weight(.bold))
                        .frame(maxWidth: 110, alignment: .trailing)
                }
                DynamicIslandExpandedRegion(.center) { RideIslandCenter(info: info, state: context.state) }
                DynamicIslandExpandedRegion(.bottom) {
                    RideIslandBottom(state: context.state, isStale: context.isStale)
                }
            } compactLeading: {
                RideBadgeSmall(info: info, compact: true)
            } compactTrailing: {
                RideIslandCompactTrailing(state: context.state, isStale: context.isStale)
            } minimal: {
                RideBadgeSmall(info: info, compact: true)
            }
            .widgetURL(context.attributes.link)
            .keylineTint(Color(rideHex: info.fillHex))
        }
    }
}
