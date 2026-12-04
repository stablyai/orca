/** A folder the user chose to always let document previews read, on the host that owns it. */
export type DocPreviewTrustedDirectory = {
  /** Runtime environment (this computer or a paired server) that serves the files. */
  environmentId: string
  /** Workspace boundary the folder was granted inside; trust applies only to grants with this base. */
  requestBase: string
  /** Absolute folder on the owning host, at or inside `requestBase`. */
  directory: string
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function isDocPreviewTrustedDirectory(value: unknown): value is DocPreviewTrustedDirectory {
  return (
    typeof value === 'object' &&
    value !== null &&
    'environmentId' in value &&
    isNonEmptyString(value.environmentId) &&
    'requestBase' in value &&
    isNonEmptyString(value.requestBase) &&
    'directory' in value &&
    isNonEmptyString(value.directory)
  )
}

export function isSameDocPreviewTrustedDirectory(
  a: DocPreviewTrustedDirectory,
  b: DocPreviewTrustedDirectory
): boolean {
  return (
    a.environmentId === b.environmentId &&
    a.requestBase === b.requestBase &&
    a.directory === b.directory
  )
}

export type DocPreviewTrustSettings = {
  /** Written only by a preview's "Always allow" after main bounds it to a live grant, never by renderer settings text. */
  docPreviewTrustedDirectories?: DocPreviewTrustedDirectory[]
}
