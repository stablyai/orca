type ParsedVersion = {
  core: [string, string, string]
  prerelease: string[]
}

function parseVersion(value: string): ParsedVersion | null {
  const normalized = value.trim().replace(/^v/i, '')
  const match = normalized.match(
    /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-.]+))?(?:\+([0-9A-Za-z-.]+))?$/
  )
  if (!match) {
    return null
  }

  return {
    core: [match[1], match[2], match[3]],
    prerelease: match[4]?.split('.') ?? []
  }
}

export function isValidAppVersion(value: string): boolean {
  return parseVersion(value) !== null
}

/** Extracts the first valid semver (with prerelease/build) from CLI `--version` output. */
export function parseCliVersion(output: string | null | undefined): string | null {
  // A sentence may end on the version ("GitHub Copilot CLI 1.0.109."); a fourth part may not.
  const version = output?.match(
    /(?<![\w.-])v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)(?![\w+-]|\.\w)/
  )?.[1]
  return version && isValidAppVersion(version) ? version : null
}

export function isPrereleaseAppVersion(value: string): boolean {
  const parsed = parseVersion(value)
  return parsed !== null && parsed.prerelease.length > 0
}

/** The release feed's perf builds (x.y.z-rc.N.perf); a perf update check offers only these. */
export function isPerfReleaseBuildVersion(value: string): boolean {
  const prerelease = parseVersion(value)?.prerelease ?? []
  return (
    prerelease.length === 3 &&
    prerelease[0] === 'rc' &&
    /^\d+$/.test(prerelease[1]) &&
    prerelease[2] === 'perf'
  )
}

export function isPerfPrereleaseAppVersion(value: string): boolean {
  const parsed = parseVersion(value)
  return parsed?.prerelease.some((identifier) => identifier.toLowerCase() === 'perf') ?? false
}

function compareIdentifiers(left: string, right: string): number {
  const leftNumeric = /^\d+$/.test(left)
  const rightNumeric = /^\d+$/.test(right)

  if (leftNumeric && rightNumeric) {
    const leftDigits = left.replace(/^0+(?=\d)/, '')
    const rightDigits = right.replace(/^0+(?=\d)/, '')
    return leftDigits.length - rightDigits.length || compareAscii(leftDigits, rightDigits)
  }
  if (leftNumeric) {
    return -1
  }
  if (rightNumeric) {
    return 1
  }
  return compareAscii(left, right)
}

function compareAscii(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1
}

/** Returns negative if left < right, 0 if equal, positive if left > right. */
export function compareAppVersions(left: string, right: string): number {
  const leftVersion = parseVersion(left)
  const rightVersion = parseVersion(right)
  if (!leftVersion || !rightVersion) {
    return 0
  }

  for (let index = 0; index < leftVersion.core.length; index += 1) {
    const leftPart = leftVersion.core[index]
    const rightPart = rightVersion.core[index]
    const comparison = compareIdentifiers(leftPart, rightPart)
    if (comparison !== 0) {
      return comparison
    }
  }

  const leftPrerelease = leftVersion.prerelease
  const rightPrerelease = rightVersion.prerelease
  if (leftPrerelease.length === 0 && rightPrerelease.length === 0) {
    return 0
  }
  if (leftPrerelease.length === 0) {
    return 1
  }
  if (rightPrerelease.length === 0) {
    return -1
  }

  for (let index = 0; index < Math.max(leftPrerelease.length, rightPrerelease.length); index += 1) {
    const leftPart = leftPrerelease[index]
    const rightPart = rightPrerelease[index]
    if (leftPart === undefined) {
      return -1
    }
    if (rightPart === undefined) {
      return 1
    }

    const comparison = compareIdentifiers(leftPart, rightPart)
    if (comparison !== 0) {
      return comparison
    }
  }

  return 0
}

/** True when `current` is at or past `target`. Unparseable or absent versions never qualify. */
export function hasReachedAppVersion(current: string, target: string | null): boolean {
  return (
    target !== null &&
    isValidAppVersion(current) &&
    isValidAppVersion(target) &&
    compareAppVersions(current, target) >= 0
  )
}
