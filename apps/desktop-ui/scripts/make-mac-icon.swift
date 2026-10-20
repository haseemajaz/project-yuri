// Builds the macOS app icon from the square logo.
//
//   swift scripts/make-mac-icon.swift app-logo-512.png app-logo-mac.png [inset]
//
// Why this exists: from macOS 26 the system checks an app icon's SHAPE. One that
// is not Apple's icon silhouette on Apple's grid is shrunk and set on a grey
// rounded plate — which looks like a transparent border around the logo. A
// full-bleed logo with its own rounded corners (app-logo-512.png) fails that
// check however good it looks.
//
// This draws the logo on the grid macOS expects: a 1024 canvas, the artwork an
// 824x824 continuous-corner square centred with 100px transparent margins. The
// logo's own tile is trimmed by `inset` (a fraction of its edge, default 0.06)
// so its rim and rounded corners fall outside the new mask.
//
// Only the mac build uses the result (electron-builder.config.js `mac.icon`);
// Windows and Linux keep the full-bleed logo, which is right for them.
import AppKit

let args = CommandLine.arguments
guard args.count >= 3, let src = NSImage(contentsOfFile: args[1]) else {
  print("usage: swift make-mac-icon.swift <logo.png> <out.png> [inset]")
  exit(1)
}
let inset = args.count > 3 ? Double(args[3]) ?? 0.06 : 0.06

let canvas = 1024.0, side = 824.0, margin = (canvas - side) / 2
let rep = NSBitmapImageRep(
  bitmapDataPlanes: nil, pixelsWide: Int(canvas), pixelsHigh: Int(canvas),
  bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
  colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

// Apple's icon silhouette is a continuous-corner square, which a superellipse
// (n = 5) matches closely — a plain rounded rect's circular corners do not.
let rect = NSRect(x: margin, y: margin, width: side, height: side)
let path = NSBezierPath()
let n = 5.0, r = side / 2
for i in 0...720 {
  let t = Double(i) / 720 * 2 * .pi
  let c = cos(t), s = sin(t)
  let x = rect.midX + r * (c < 0 ? -1 : 1) * pow(abs(c), 2 / n)
  let y = rect.midY + r * (s < 0 ? -1 : 1) * pow(abs(s), 2 / n)
  if i == 0 { path.move(to: NSPoint(x: x, y: y)) } else { path.line(to: NSPoint(x: x, y: y)) }
}
path.close()
path.addClip()

let w = src.size.width, h = src.size.height
let from = NSRect(x: w * inset, y: h * inset, width: w * (1 - 2 * inset), height: h * (1 - 2 * inset))
src.draw(in: rect, from: from, operation: .sourceOver, fraction: 1)

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: args[2]))
print("wrote \(args[2])")
