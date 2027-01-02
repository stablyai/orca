// Fleet rows and sections the owner opened or closed, kept while the app runs; a host starts
// collapsed so one busy host does not bury the others, a section starts as its caller says.
const expanded = new Map<string, boolean>()

export function isFleetHostExpanded(key: string, fallback = false): boolean {
  return expanded.get(key) ?? fallback
}

export function setFleetHostExpanded(key: string, open: boolean): void {
  expanded.set(key, open)
}
