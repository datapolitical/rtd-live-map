// Reads the words in screenshots, for ios/lock-screen.sh (it runs on the Mac, not in the simulator).
// Usage: lock-screen-ocr IMAGE... prints one JSON line per image:
//   {"file": "dark-short.png", "width": 1206, "height": 2622, "lines": [{"text": "to Union Station", "x": 0.2, "y": 0.4, "w": 0.3, "h": 0.02}, ...]}
// x, y, w, h are fractions of the image, y counted from the top.
import AppKit
import Foundation
import Vision

func read(_ path: String) -> [String: Any] {
    let name = (path as NSString).lastPathComponent
    guard let image = NSImage(contentsOfFile: path),
          let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        return ["file": name, "error": "could not open the image"]
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.recognitionLanguages = ["en-US"]
    do {
        try VNImageRequestHandler(cgImage: cg).perform([request])
    } catch {
        return ["file": name, "error": "\(error)"]
    }
    var lines = [[String: Any]]()
    for observation in request.results ?? [] {
        guard let best = observation.topCandidates(1).first else { continue }
        let box = observation.boundingBox
        lines.append(["text": best.string, "x": box.minX, "y": 1 - box.maxY, "w": box.width, "h": box.height])
    }
    lines.sort { ($0["y"] as? Double ?? 0) < ($1["y"] as? Double ?? 0) }
    return ["file": name, "width": cg.width, "height": cg.height, "lines": lines]
}

for path in CommandLine.arguments.dropFirst() {
    let item = read(path)
    if let data = try? JSONSerialization.data(withJSONObject: item, options: [.sortedKeys]),
       let text = String(data: data, encoding: .utf8) {
        print(text)
    }
}
