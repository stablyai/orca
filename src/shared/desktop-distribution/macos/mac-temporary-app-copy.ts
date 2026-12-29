const TEMPORARY_COPY =
  /^(?:\/private)?\/var\/folders\/[^/]+\/[^/]+\/[^/]+\/AppTranslocation\/[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}\/d\/[^/]+\.app\//i

/** macOS runs a quarantined app from a read-only mount that vanishes when it quits. */
export function isInMacTemporaryAppCopy(path: string, platform = process.platform): boolean {
  return platform === 'darwin' && TEMPORARY_COPY.test(path)
}
