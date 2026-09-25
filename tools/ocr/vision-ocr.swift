// Local OCR with Apple's Vision framework (macOS). Read-only: reads image files, prints JSON.
// Usage: vision-ocr <image> [<image> …]   or   vision-ocr  (paths on stdin, persistent)  →  one JSON line per image:
// {"file": "...", "ms": 123, "width": 1170, "height": 2532, "lines": [{"text": "...", "confidence": 0.98, "box": [x, y, w, h]}]}
import Foundation
import Vision
import AppKit

func ocr(_ path: String) -> [String: Any] {
  let start = Date()
  guard let img = NSImage(contentsOfFile: path), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    return ["file": path, "error": "cannot read image"]
  }
  var lines: [[String: Any]] = []
  let req = VNRecognizeTextRequest { r, _ in
    for obs in (r.results as? [VNRecognizedTextObservation]) ?? [] {
      guard let top = obs.topCandidates(1).first else { continue }
      let b = obs.boundingBox
      lines.append(["text": top.string, "confidence": top.confidence, "box": [b.origin.x, 1 - b.origin.y - b.height, b.width, b.height]])
    }
  }
  req.recognitionLevel = .accurate
  req.recognitionLanguages = ["es-ES", "en-US"]
  // odds and lines must be read as printed: no dictionary "correction" of digits
  req.usesLanguageCorrection = false
  let handler = VNImageRequestHandler(cgImage: cg, options: [:])
  do { try handler.perform([req]) } catch { return ["file": path, "error": "\(error)"] }
  // top-to-bottom, then left-to-right
  lines.sort { a, b in
    let ya = (a["box"] as! [CGFloat])[1], yb = (b["box"] as! [CGFloat])[1]
    if abs(ya - yb) > 0.01 { return ya < yb }
    return (a["box"] as! [CGFloat])[0] < (b["box"] as! [CGFloat])[0]
  }
  return ["file": path, "ms": Int(Date().timeIntervalSince(start) * 1000), "width": cg.width, "height": cg.height, "lines": lines]
}

func emit(_ path: String) {
  let data = try! JSONSerialization.data(withJSONObject: ocr(path), options: [])
  print(String(data: data, encoding: .utf8)!)
  fflush(stdout)
}

let args = CommandLine.arguments.dropFirst()
if args.isEmpty {
  // persistent mode: one image path per stdin line (keeps Vision warm: no cold start per image)
  while let line = readLine() {
    let p = line.trimmingCharacters(in: .whitespaces)
    if !p.isEmpty { emit(p) }
  }
} else {
  for path in args { emit(path) }
}
