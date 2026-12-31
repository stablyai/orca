/** Orders strings the same on every machine and never calls two different strings equal, as a locale can. */
export function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}
