/** Share the CLI’s exact Electron --serve-* and plain orcad argv with runtime tests; flags previously vanished at this boundary (#30120). */
export type ServeOrcaAppArgs = {
  json?: boolean
  port?: string | null
  bind?: string | null
  pairingAddress?: string | null
  noPairing?: boolean
  mobilePairing?: boolean
  grantDesktopControl?: boolean
  /** This machine's own `orca` CLI may create bots (`orca bot create` without --offer). */
  allowCliBotCreate?: boolean
  allowPublic?: boolean
  refusePublic?: boolean
  recipeJson?: boolean
  projectRoot?: string | null
  /** Starts Electron serve despite a remembered macOS startup abort in this environment. */
  force?: boolean
  /** Restart the server under a service manager instead of exiting with it; never inferred. */
  supervise?: boolean
  /** The AppImage the supervisor restarts from once replaced, set only while it watches; never a flag. */
  appImageRelaunchTarget?: string | null
}

/** Serialize optional serve flags for either the CLI or Electron's internal argv form. */
export function serveOptionArgs(args: ServeOrcaAppArgs, prefix: '--' | '--serve-'): string[] {
  return [
    ...(args.json ? [`${prefix}json`] : []),
    ...(args.port ? [`${prefix}port`, args.port] : []),
    ...(args.bind ? [`${prefix}bind`, args.bind] : []),
    ...(args.pairingAddress ? [`${prefix}pairing-address`, args.pairingAddress] : []),
    ...(args.noPairing ? [`${prefix}no-pairing`] : []),
    ...(args.mobilePairing ? [`${prefix}mobile-pairing`] : []),
    ...(args.grantDesktopControl ? [`${prefix}grant-desktop-control`] : []),
    ...(args.allowCliBotCreate ? [`${prefix}allow-cli-bot-create`] : []),
    ...(args.allowPublic ? [`${prefix}allow-public`] : []),
    ...(args.refusePublic ? [`${prefix}refuse-public`] : []),
    ...(args.recipeJson && args.projectRoot
      ? [`${prefix}recipe-json`, `${prefix}project-root`, args.projectRoot]
      : [])
  ]
}

/** `bindHost` exists for tests, which must not listen on every interface. */
export function orcadServeArgs(
  args: ServeOrcaAppArgs,
  webClientRoot?: string,
  bindHost = '0.0.0.0'
): string[] {
  // Passed via ORCA_SERVE_ALLOW_CLI_BOT_CREATE env instead so older orcad parsers don't abort.
  const { bind, allowCliBotCreate: _allowCliBotCreate, ...options } = args
  void _allowCliBotCreate
  return [
    '--bind',
    bind ?? bindHost,
    ...serveOptionArgs(options, '--'),
    ...(webClientRoot ? ['--web-client-root', webClientRoot] : [])
  ]
}
