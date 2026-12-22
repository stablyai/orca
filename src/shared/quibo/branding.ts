/** The app's user-visible name. Install identity (appId, productName) lives in electron-builder.config.cjs. */
export const APP_NAME = 'Quibo'

/** The only CLI command the packaged Mac app installs; Windows ships `orca`, Linux `orca-ide`. */
const MAC_CLI_COMMAND = 'quibo'

const MAC_APP_RESOURCES = /\.app\/Contents\/Resources\//

/** `quibo` when that is the command the user can type, else undefined. */
export function quiboCliCommand(
  platform: NodeJS.Platform = process.platform,
  entry: string | undefined = process.argv[1]
): string | undefined {
  if (platform !== 'darwin' || !entry) {
    return undefined
  }
  const typed = entry.endsWith(`/${MAC_CLI_COMMAND}`)
  return typed || MAC_APP_RESOURCES.test(entry) ? MAC_CLI_COMMAND : undefined
}

// `Orca Computer Use` is the real name of a helper app in System Settings.
const UPSTREAM_NAME = /\b(?:([Aa])n )?Orca\b(?! Computer Use)/g

/** For static copy only: messages can carry paths and names that must stay as written. */
export function brandName(text: string): string {
  return text.replace(UPSTREAM_NAME, (_match, article: string | undefined) =>
    article ? `${article} ${APP_NAME}` : APP_NAME
  )
}
