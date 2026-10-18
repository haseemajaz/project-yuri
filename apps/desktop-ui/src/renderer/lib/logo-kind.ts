/**
 * How a connector's logo is drawn. The daemon sends logos inline as data URIs;
 * anything else (an outside URL, a non-image) is never loaded — the initial tile shows instead.
 * SVG glyphs (simple-icons) carry no fill, so they are drawn as a mask in the text colour;
 * raster logos keep their own colours.
 */
/** Same shape the daemon's cache accepts: a base64 image data URI and nothing else. */
const INLINE_IMAGE = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/

export type LogoKind = 'svg' | 'raster'

export function logoKind(dataUri: string | undefined): LogoKind | null {
  if (!dataUri || !INLINE_IMAGE.test(dataUri)) return null
  return dataUri.startsWith('data:image/svg+xml') ? 'svg' : 'raster'
}
