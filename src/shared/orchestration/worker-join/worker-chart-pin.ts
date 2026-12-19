/** Ref and the one version helm gets for it. A tag on the ref (`oci://…/chart:1.2.3-x`) is the
 *  published chart version and wins: helm refuses a tag next to a different --version. */
export function pinWorkerChart(
  ref: string,
  version: string | null
): { ref: string; version: string } | null {
  const colon = ref.lastIndexOf(':')
  if (colon > ref.lastIndexOf('/') && ref.lastIndexOf('/') > 'oci://'.length) {
    const tag = ref.slice(colon + 1)
    // OCI tags spell semver's + as _.
    return tag ? { ref: ref.slice(0, colon), version: tag.replaceAll('_', '+') } : null
  }
  return version ? { ref, version } : null
}

/** The ref helm installs, its version as the tag (`+` spelled `_`): one version, no --version. */
export function pinnedChartRef(chart: { ref: string; version: string }): string {
  return `${chart.ref}:${chart.version.replaceAll('+', '_')}`
}
