// Regenerates the extension's icons and the README's copy. Run from the repo's top folder:
//   swift scripts/make-icon.swift
import AppKit

// A password box with three dots and the text cursor, drawn on a 1024pt canvas.

let sRGB = CGColorSpace(name: CGColorSpace.sRGB)!

func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255, alpha: alpha)
}

func roundedRect(_ rect: CGRect, _ radius: CGFloat) -> CGPath {
    CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
}

func circle(_ x: CGFloat, _ y: CGFloat, _ radius: CGFloat) -> CGPath {
    CGPath(ellipseIn: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2), transform: nil)
}

extension CGContext {
    /// Fills `path` with a gradient, top to bottom unless given other points.
    func fill(_ path: CGPath, _ top: CGColor, _ bottom: CGColor, from: CGPoint? = nil, to: CGPoint? = nil) {
        let box = path.boundingBox
        let gradient = CGGradient(colorsSpace: sRGB, colors: [top, bottom] as CFArray, locations: [0, 1])!
        saveGState()
        addPath(path)
        clip()
        drawLinearGradient(gradient, start: from ?? CGPoint(x: box.midX, y: box.maxY),
                           end: to ?? CGPoint(x: box.midX, y: box.minY),
                           options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        restoreGState()
    }

    func fill(_ path: CGPath, _ solid: CGColor) {
        addPath(path)
        setFillColor(solid)
        fillPath()
    }

    /// Shadows ignore the context's scale, so it's passed in.
    func dropShadow(_ path: CGPath, y: CGFloat, blur: CGFloat, alpha: CGFloat, scale: CGFloat) {
        saveGState()
        setShadow(offset: CGSize(width: 0, height: y * scale), blur: blur * scale, color: color(0x000000, alpha))
        fill(path, color(0x222222))
        restoreGState()
    }
}

enum Style {
    case page      // Apple's macOS grid (an 824pt rounded square, inset 100) with a shadow, for the README
    case full      // the same drawing filling the canvas, for the browser's extensions page and our own pages
    case toolbar   // 16 and 32px: a bigger box, no cursor or shadow, edges on whole pixels at 16px
}

let ink = color(0x3B1FA8)

func draw(_ ctx: CGContext, scale: CGFloat, style: Style) {
    ctx.scaleBy(x: scale, y: scale)
    if style == .full {  // blow the 824pt body up to the whole canvas
        ctx.scaleBy(x: 1024 / 824, y: 1024 / 824)
        ctx.translateBy(x: -100, y: -100)
    }
    let side: CGFloat = style == .toolbar ? 1024 : 824
    let inset = (1024 - side) / 2
    let body = roundedRect(CGRect(x: inset, y: inset, width: side, height: side), side * 0.2245)
    if style == .page { ctx.dropShadow(body, y: -12, blur: 28, alpha: 0.35, scale: scale) }
    ctx.fill(body, color(0xB14BFF), color(0x3A22C9),
             from: CGPoint(x: 250, y: 1024 - inset), to: CGPoint(x: 780, y: inset))

    if style == .toolbar {
        ctx.fill(roundedRect(CGRect(x: 64, y: 320, width: 896, height: 384), 128), color(0xFFFFFF))
        for x in [256, 512, 768] as [CGFloat] { ctx.fill(circle(x, 512, 72), ink) }
        return
    }
    let field = roundedRect(CGRect(x: 182, y: 352, width: 660, height: 320), 104)
    ctx.dropShadow(field, y: -16, blur: 40, alpha: 0.38, scale: scale)
    ctx.fill(field, color(0xFFFFFF), color(0xD3D8E4))
    for x in [318, 458, 598] as [CGFloat] { ctx.fill(circle(x, 512, 50), ink) }
    ctx.fill(roundedRect(CGRect(x: 706, y: 412, width: 36, height: 200), 18), color(0xFF3D8B))
}

func writePNG(_ pixels: Int, _ style: Style, to path: String) throws {
    let ctx = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
                        space: sRGB, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.interpolationQuality = .high
    draw(ctx, scale: CGFloat(pixels) / 1024, style: style)
    let png = NSBitmapImageRep(cgImage: ctx.makeImage()!).representation(using: .png, properties: [:])!
    try png.write(to: URL(fileURLWithPath: path))
}

// src/manifest.json already lists these names.
try writePNG(16, .toolbar, to: "src/icons/icon16.png")
try writePNG(32, .toolbar, to: "src/icons/icon32.png")
try writePNG(128, .full, to: "src/icons/icon128.png")
try writePNG(256, .page, to: "docs/icon.png")
