/** Orca's folder for bots' git and gh: `bin/gh` (the stand-in), `gitconfig`, and `gh` (gh's own). */
export const BOT_GITHUB_DIR_ENV = 'ORCA_BOT_GITHUB_DIR'
/** The GIT_CONFIG_GLOBAL the session had before Orca's; unset when it had none. */
export const BOT_GIT_CONFIG_BEFORE_ENV = 'ORCA_BOT_GIT_CONFIG_BEFORE'

/** The raw commands of Orca's CLI that the stand-in and the git settings file run. */
export const BOT_GH_COMMAND = 'bot-gh'
export const BOT_GIT_CREDENTIAL_COMMAND = 'bot-git-credential'
