/**
 * A leading space is a paste artifact: before an absolute or home path it made readers resolve the value inside
 * every repo (STA-14308), before a relative one it named a " .orca" folder inside every repo (#61959).
 */
export function normalizeWorkspaceDirInput(value: string): string {
  // Trailing characters stay byte-exact: they can be part of a real folder name.
  return value.trimStart()
}
