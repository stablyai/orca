// Detect failed Get-AuthenticodeSignature spawning (EDR, timeout, revocation stalls) for actionable copy.
// Exclude wrong-publisher mismatches: those are integrity failures, not environment interference.
export function isWindowsSignatureCheckUnavailableFailure(message: string): boolean {
  const normalized = message.toLowerCase()
  if (normalized.includes('not signed by the application owner')) {
    return false
  }
  return normalized.includes('get-authenticodesignature')
}

// electron-updater uses this phrase for every rejected signature, not only a wrong owner; require a security stop, not ordinary retry copy.
export function isWindowsSignatureMismatchFailure(message: string): boolean {
  return message.toLowerCase().includes('not signed by the application owner')
}

// Status 1 (UnknownError) means Windows couldn't validate the signature, so the publisher may not be the problem.
export function isWindowsSignatureUnverifiedFailure(message: string): boolean {
  return /not signed by the application owner: [^{]*raw info: \{\s*"Status": 1,/i.test(message)
}
