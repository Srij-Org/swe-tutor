// Render an SVG to a PNG with AppKit: osascript -l JavaScript render_icon.js in.svg out.png width [height]
// (height defaults to width: a square icon).
ObjC.import('AppKit')
function run(argv) {
  const [src, dest, widthArg, heightArg] = argv
  const width = parseInt(widthArg || '1024', 10)
  const height = parseInt(heightArg || widthArg || '1024', 10)
  const image = $.NSImage.alloc.initWithContentsOfFile(src)
  if (image.isNil()) throw new Error('could not read ' + src)
  const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
    null, width, height, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0)
  rep.size = $.NSMakeSize(width, height)
  $.NSGraphicsContext.saveGraphicsState
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep))
  image.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, width, height), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1.0)
  $.NSGraphicsContext.currentContext.flushGraphics
  $.NSGraphicsContext.restoreGraphicsState
  const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}))
  if (!png.writeToFileAtomically(dest, true)) throw new Error('could not write ' + dest)
}
