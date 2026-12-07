// Keeps the request short for proxies and Windows command lines; real filters use a few labels.
const GITLAB_FILTER_LABELS_MAX_ENCODED_LENGTH = 2048

/** Whether a label name survives the trip into GitLab's comma-separated `labels=` filter unchanged. */
export function isGitLabLabelFilterName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name !== '' &&
    // Encoding never shortens a name, so this refuses a huge one before the checks below walk it.
    name.length <= GITLAB_FILTER_LABELS_MAX_ENCODED_LENGTH &&
    name === name.trim() &&
    !name.includes(',') &&
    // A line break ends the CSV value glab reads from --label.
    ![...name].some((char) => char < ' ') &&
    // GitLab reads these as "no label", "any label" and a scoped-label wildcard, not as names.
    !['none', 'any', 'no label'].includes(name.toLowerCase()) &&
    !name.endsWith('::*') &&
    name.isWellFormed() &&
    // Every offered name fits the request on its own, so picking it always applies.
    encodeURIComponent(name).length <= GITLAB_FILTER_LABELS_MAX_ENCODED_LENGTH
  )
}

export function normalizeGitLabLabelNames(value: readonly unknown[]): string[] {
  const names: string[] = []
  // Length of the encoded comma-joined list, as `labels=` sends it.
  let encodedLength = 0
  for (const name of new Set(value.filter(isGitLabLabelFilterName))) {
    encodedLength += encodeURIComponent(name).length + (names.length > 0 ? 3 : 0)
    if (encodedLength > GITLAB_FILTER_LABELS_MAX_ENCODED_LENGTH) {
      break
    }
    names.push(name)
  }
  return names
}

/** Whether a request's labels reach GitLab exactly as sent; absent means no filter. */
export function isGitLabLabelFilter(value: unknown): value is string[] | undefined {
  return (
    value === undefined ||
    (Array.isArray(value) && normalizeGitLabLabelNames(value).length === value.length)
  )
}
