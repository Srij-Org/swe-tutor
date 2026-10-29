/** Behind the knowledge map: a faint, still dot grid with a soft warm light near the top (index.css,
 * .map-dots). Still on purpose: the map is for reading, so nothing behind it moves. */
export function MapBackdrop() {
  return <div aria-hidden className="map-dots pointer-events-none absolute inset-0" />
}
