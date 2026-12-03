import AppKit

let directory = URL(fileURLWithPath: CommandLine.arguments[1])
for base in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = base * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        let context = NSGraphicsContext(bitmapImageRep: bitmap)!
        NSGraphicsContext.current = context
        let unit = CGFloat(pixels) / 1024
        context.cgContext.scaleBy(x: unit, y: unit)
        let tile = NSBezierPath(roundedRect: NSRect(x: 66, y: 66, width: 892, height: 892), xRadius: 199, yRadius: 199)
        let coral = NSColor(srgbRed: 1, green: 0.40, blue: 0.43, alpha: 1)
        let pink = NSColor(srgbRed: 0.90, green: 0.13, blue: 0.39, alpha: 1)
        NSGradient(starting: coral, ending: pink)!.draw(in: tile, angle: -62)
        NSColor.white.setFill()
        for (index, height) in [176, 324, 470, 294, 201].enumerated() {
            let h = CGFloat(height)
            let rect = NSRect(x: CGFloat(254 + index * 111), y: (1024 - h) / 2, width: 72, height: h)
            NSBezierPath(roundedRect: rect, xRadius: 36, yRadius: 36).fill()
        }
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        let filename = "icon_\(base)x\(base)\(suffix).png"
        try bitmap.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent(filename))
    }
}
