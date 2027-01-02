/** Written into apps packaged by `pnpm build:mac`; official apps do not carry it. */
export const SOURCE_BUILD_FILENAME = 'orca-source-build.json'

/** The checkout an app was packaged from. */
export type SourceBuild = {
  checkout: string
  commit: string
  /** Files with uncommitted changes went into the package, so no commit holds them. */
  uncommitted: boolean
  /** Set on apps that Orca updated: the commit of the user's own branch that went into it. */
  carried?: string
}

/** `1.4.324-local.…` was built from 1.4.324, which semver would otherwise call an update for it. */
export function releaseOfSourceBuild(version: string): string {
  return version.replace(/[-.]local\..*$/, '')
}
