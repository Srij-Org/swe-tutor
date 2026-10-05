// Render an SVG to a transparent PNG with AppKit: osascript -l JavaScript render_icon.js in.svg out.png size
ObjC.import('AppKit')
function run(argv) {
  const [src, dest, sizeArg] = argv
  const size = parseInt(sizeArg || '1024', 10)
  const image = $.NSImage.alloc.initWithContentsOfFile(src)
  if (image.isNil()) throw new Error('could not read ' + src)
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, size, size, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0)
  rep.size = $.NSMakeSize(size, size)
  $.NSGraphicsContext.saveGraphicsState
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep))
  image.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, size, size), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1.0)
  $.NSGraphicsContext.currentContext.flushGraphics
  $.NSGraphicsContext.restoreGraphicsState
  const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}))
  if (!png.writeToFileAtomically(dest, true)) throw new Error('could not write ' + dest)
}
