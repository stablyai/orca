export type ProjectInstructionsPathCheck =
  | { ok: true; path: string | undefined }
  | { ok: false; reason: 'absolute' | 'outside' }

/** Checks a typed `instructionsPath`; the host that reads the file re-checks containment on disk. */
export function checkProjectInstructionsPath(raw: string): ProjectInstructionsPathCheck {
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: true, path: undefined }
  }
  // The reading host may run any OS: refuse POSIX, drive-letter and UNC roots, and home shorthand.
  if (/^[\\/]/.test(trimmed) || /^[A-Za-z]:/.test(trimmed) || /^~([\\/]|$)/.test(trimmed)) {
    return { ok: false, reason: 'absolute' }
  }
  const segments = trimmed.split(/[\\/]+/).filter((segment) => segment && segment !== '.')
  // './C:/x' would otherwise normalize to a drive path.
  if (/^[A-Za-z]:/.test(segments[0] ?? '')) {
    return { ok: false, reason: 'absolute' }
  }
  if (segments.length === 0 || segments.includes('..')) {
    return { ok: false, reason: 'outside' }
  }
  // Forward slashes resolve on every host OS.
  return { ok: true, path: segments.join('/') }
}
