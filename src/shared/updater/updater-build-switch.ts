/** Substituted by the app, web client and orcad builds; absent (on) in tests and the CLI. */
declare const ORCA_BUILD_UPDATER: 'on' | 'off' | undefined

/** False in a build made with ORCA_BUILD_UPDATER=off, which never checks for, downloads or installs an update. */
export const UPDATER_IN_BUILD =
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- undeclared outside those builds; a bare read throws.
  typeof ORCA_BUILD_UPDATER === 'undefined' || ORCA_BUILD_UPDATER !== 'off'
