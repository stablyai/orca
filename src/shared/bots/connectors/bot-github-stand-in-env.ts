/** Orca's folder for bots' git and gh: `bin/gh` (the stand-in), `gh` (gh's own), git settings files. */
export const BOT_GITHUB_DIR_ENV = 'ORCA_BOT_GITHUB_DIR'

/** The raw commands of Orca's CLI that the stand-in and git run. */
export const BOT_GH_COMMAND = 'bot-gh'
export const BOT_GIT_CREDENTIAL_COMMAND = 'bot-git-credential'

// As `git -c` hands settings to its children: read last, so no repository's own helper comes after
// Orca's and is given the app's sign-in to keep. One variable whose name agents don't drop, unlike
// GIT_CONFIG_KEY_0 (#26594). The empty helper clears the person's; Orca's asks those first.
const GITHUB_CREDENTIAL = 'credential.https://github.com'
export const BOT_GIT_PARAMETERS = [
  `${GITHUB_CREDENTIAL}.helper=`,
  `${GITHUB_CREDENTIAL}.helper=!"$ORCA_CLI_COMMAND" ${BOT_GIT_CREDENTIAL_COMMAND}`,
  `${GITHUB_CREDENTIAL}.useHttpPath=true`
]
  .map((setting) => `'${setting}'`)
  .join(' ')
