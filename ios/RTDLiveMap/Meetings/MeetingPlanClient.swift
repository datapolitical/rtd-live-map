import Foundation

// The one request this feature makes to the network (apart from Apple's place search for an address with no pin): two
// points, a time and a count, sent to the app's relay, which asks RTD's planner. No title, address or identifier goes with it.
final class MeetingPlanClient: MeetingPlanning {
    static let endpoint = URL(string: "https://live.chrisfnicholson.com/live/plan")!
    private let session = URLSession(configuration: .ephemeral)

    func plan(_ request: MeetingPlanRequest) async -> Result<MeetingPlanAnswer, MeetingPlanFailure> {
        guard let body = try? JSONEncoder().encode(request) else { return .failure(.badRequest) }
        var call = URLRequest(url: Self.endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        call.httpMethod = "POST"
        call.setValue("application/json", forHTTPHeaderField: "Content-Type")
        call.httpBody = body
        do {
            let (data, response) = try await session.data(for: call)
            guard let http = response as? HTTPURLResponse else { return .failure(.unavailable) }
            return MeetingPlanReply.interpret(status: http.statusCode, body: data, retryAfterHeader: http.value(forHTTPHeaderField: "Retry-After"))
        } catch {
            return .failure(.unavailable)
        }
    }
}
