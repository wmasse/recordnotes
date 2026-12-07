// Draws the RecordNotes app icon (1024x1024 PNG): a white notebook page on navy with ruled lines and a red record dot.
// Usage: swift make-icon.swift out.png
import AppKit

let size: CGFloat = 1024
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"

let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size),
                           bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                           colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

func rgb(_ hex: Int, _ a: CGFloat = 1) -> NSColor {
    NSColor(deviceRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255, alpha: a)
}

// Background tile (macOS icon grid: 824pt tile inset 100pt, ~185pt corner radius)
let tile = NSRect(x: 100, y: 100, width: 824, height: 824)
let tilePath = NSBezierPath(roundedRect: tile, xRadius: 185, yRadius: 185)
NSGradient(starting: rgb(0x22335C), ending: rgb(0x14213D))!.draw(in: tilePath, angle: -90)

// Paper sheet
let sheet = NSRect(x: 250, y: 215, width: 524, height: 600)
let shadow = NSShadow()
shadow.shadowColor = rgb(0x000000, 0.28)
shadow.shadowBlurRadius = 30
shadow.shadowOffset = NSSize(width: 0, height: -12)
NSGraphicsContext.saveGraphicsState()
shadow.set()
rgb(0xFFFFFF).setFill()
NSBezierPath(roundedRect: sheet, xRadius: 36, yRadius: 36).fill()
NSGraphicsContext.restoreGraphicsState()

// Ruled lines
rgb(0xC4CCDD).setFill()
for i in 0..<5 {
    let y = 300 + CGFloat(i) * 82
    let w: CGFloat = i == 0 ? 250 : 400
    NSBezierPath(roundedRect: NSRect(x: 312, y: y, width: w, height: 22), xRadius: 11, yRadius: 11).fill()
}

// Record dot with a white ring, top right of the sheet
let dotCenter = NSPoint(x: 690, y: 720)
rgb(0xFFFFFF).setFill()
NSBezierPath(ovalIn: NSRect(x: dotCenter.x - 92, y: dotCenter.y - 92, width: 184, height: 184)).fill()
rgb(0xC0402C).setFill()
NSBezierPath(ovalIn: NSRect(x: dotCenter.x - 70, y: dotCenter.y - 70, width: 140, height: 140)).fill()

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out)")
