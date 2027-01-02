export function setsEqual<T>(left: ReadonlySet<T>, right: ReadonlySet<T>): boolean {
  if (left === right) {
    return true
  }
  if (left.size !== right.size) {
    return false
  }
  for (const item of left) {
    if (!right.has(item)) {
      return false
    }
  }
  return true
}
