// Hosts whose agents the owner opened on the Fleet view, kept while the app runs; every host starts
// collapsed so one busy host does not bury the others.
const expanded = new Set<string>()

export function isFleetHostExpanded(key: string): boolean {
  return expanded.has(key)
}

export function setFleetHostExpanded(key: string, open: boolean): void {
  if (open) {
    expanded.add(key)
  } else {
    expanded.delete(key)
  }
}
