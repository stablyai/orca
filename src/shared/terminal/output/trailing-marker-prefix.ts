/** Returns a finder for the longest suffix of a chunk that is a proper prefix of the ASCII `marker`,
 *  i.e. the part of a marker a PTY chunk boundary split off. */
export function createTrailingMarkerPrefixFinder(marker: string): (data: string) => string {
  const prefixes: string[] = []
  // Indexed by char code: a chunk whose last char ends no prefix returns without scanning.
  const endsSomePrefix = new Uint8Array(128)
  for (let length = marker.length - 1; length > 0; length -= 1) {
    prefixes.push(marker.slice(0, length))
    endsSomePrefix[marker.charCodeAt(length - 1)] = 1
  }
  return (data) => {
    if (endsSomePrefix[data.charCodeAt(data.length - 1)] !== 1) {
      return ''
    }
    return prefixes.find((prefix) => data.endsWith(prefix)) ?? ''
  }
}
