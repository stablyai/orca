import { isAbsolute, relative, sep } from 'node:path'

const WSL_UNC_PATTERN = /^(?:\\\\|\/\/)(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)([\\/][\s\S]*)?$/i

/** Normalizes WSL UNC server/distro case while preserving exact case in the Linux tail. */
function normalizeWslUncCanonicalKey(pathValue: string): string | null {
  const match = WSL_UNC_PATTERN.exec(pathValue)
  if (!match) {
    return null
  }
  const distro = match[1].toLowerCase()
  const rawTail = match[2] ?? ''
  const tail = rawTail.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '')
  return `//wsl/${distro}${tail}`
}

function isCaseInsensitiveWindowsPath(pathValue: string): boolean {
  return process.platform === 'win32' && normalizeWslUncCanonicalKey(pathValue) === null
}

export function isSameCanonicalPath(pathA: string, pathB: string): boolean {
  const wslA = normalizeWslUncCanonicalKey(pathA)
  const wslB = normalizeWslUncCanonicalKey(pathB)
  if (wslA !== null || wslB !== null) {
    return wslA !== null && wslA === wslB
  }
  if (pathA === pathB) {
    return true
  }
  return isCaseInsensitiveWindowsPath(pathA) && relative(pathA, pathB) === ''
}

/** Byte-exact canonical containment on POSIX and WSL UNC tails so distinct NFC/NFD or case-variant Linux dirs stay separate; folds only non-WSL Windows path case. */
export function isCanonicalPathInsideOrEqual(
  canonicalRoot: string,
  canonicalCandidate: string
): boolean {
  const wslRoot = normalizeWslUncCanonicalKey(canonicalRoot)
  const wslCandidate = normalizeWslUncCanonicalKey(canonicalCandidate)
  if (wslRoot !== null || wslCandidate !== null) {
    if (wslRoot === null || wslCandidate === null) {
      return false
    }
    return wslCandidate === wslRoot || wslCandidate.startsWith(`${wslRoot}/`)
  }
  if (canonicalCandidate === canonicalRoot) {
    return true
  }
  const rel = relative(canonicalRoot, canonicalCandidate)
  if (rel === '') {
    return isCaseInsensitiveWindowsPath(canonicalRoot)
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/** Non-empty relative path from `root` down to `candidate` under the containment rules above, else null; WSL UNC server aliases (`wsl$`, `wsl.localhost`) may differ. */
export function canonicalRelativeChildPath(root: string, candidate: string): string | null {
  if (!isCanonicalPathInsideOrEqual(root, candidate)) {
    return null
  }
  const wslRoot = normalizeWslUncCanonicalKey(root)
  const wslCandidate = normalizeWslUncCanonicalKey(candidate)
  const rel =
    wslRoot !== null && wslCandidate !== null
      ? wslCandidate
          .slice(wslRoot.length + 1)
          .split('/')
          .join(sep)
      : relative(root, candidate)
  return rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? rel : null
}
