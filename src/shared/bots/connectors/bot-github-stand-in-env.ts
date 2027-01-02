/** Orca's folder for bots' git and gh: `bin/gh` (the stand-in), `gh` (gh's own), git settings files. */
export const BOT_GITHUB_DIR_ENV = 'ORCA_BOT_GITHUB_DIR'

/** The raw commands of Orca's CLI that the stand-in and git run. */
export const BOT_GH_COMMAND = 'bot-gh'
export const BOT_GIT_CREDENTIAL_COMMAND = 'bot-git-credential'

const ORCAS_HELPER = `!"$ORCA_CLI_COMMAND" ${BOT_GIT_CREDENTIAL_COMMAND}`

// The empty helper clears the person's.
const loginHelper = (at: string, helper: string): string[] => [
  `credential.${at}.helper=`,
  `credential.${at}.helper=${helper}`,
  `credential.${at}.useHttpPath=true`
]

const asParameters = (settings: readonly string[]): string =>
  settings.map((setting) => `'${setting}'`).join(' ')

// As `git -c` hands settings to its children: read last, so no repository's own helper comes after
// Orca's and is given the app's sign-in to keep. One variable whose name agents don't drop, unlike
// GIT_CONFIG_KEY_0 (#26594).
/** Orca's helper asks the person's first. */
export const BOT_GIT_PARAMETERS = asParameters(loginHelper('https://github.com', ORCAS_HELPER))

/** An https address of GitHub stands for itself, against a rule of the person's that turns it into SSH;
 *  of two such the first read wins. */
export const GITHUB_ADDRESSES_OVER_HTTPS = [
  'git@github.com:',
  'ssh://git@github.com/',
  'https://github.com/'
]
const OVER_HTTPS = GITHUB_ADDRESSES_OVER_HTTPS.flatMap((address) => [
  `url.https://github.com/.insteadOf=${address}`,
  `url.https://github.com/.pushInsteadOf=${address}`
])
const OTHER_GITHUB_HOSTS = ['https://*.github.com', 'http://github.com', 'http://*.github.com']
// Git sends such a header beside its own sign-in; empty clears those the person has set.
const NO_PERSONS_HEADERS = ['https://github.com', ...OTHER_GITHUB_HOSTS].map(
  (host) => `http.${host}.extraHeader=`
)
// The person's key would sign a commit that isn't theirs, or ask them for it.
const UNSIGNED = ['commit.gpgSign=false', 'tag.gpgSign=false']

/** Beside BOT_GIT_PARAMETERS, for a bot that is never its person. */
export const NEVER_PERSON_GIT_PARAMETERS = asParameters([
  ...OTHER_GITHUB_HOSTS.flatMap((host) => loginHelper(host, ORCAS_HELPER)),
  ...NO_PERSONS_HEADERS,
  ...OVER_HTTPS,
  ...UNSIGNED
])

/** Where a team's bot has no GitHub yet: git says so and stops, and gh takes this token, which GitHub
 *  refuses, before whoever is signed in there. */
export const NO_GITHUB_TOKEN = 'this-bot-has-no-github-here'
const REFUSES =
  '!f() { echo "This bot is not able to work on GitHub on this computer yet. After its task, start this chat again to go on with your own sign-in." >&2; echo quit=1; }; f'
export const NO_GITHUB_GIT_PARAMETERS = asParameters([
  ...['https://github.com', ...OTHER_GITHUB_HOSTS].flatMap((host) => loginHelper(host, REFUSES)),
  ...NO_PERSONS_HEADERS,
  ...OVER_HTTPS,
  ...UNSIGNED
])

/** The person's own SSH command, which the one below runs for every other host. Set for every bot that
 *  is never its person. */
export const PERSONS_SSH_ENV = 'ORCA_PERSONS_GIT_SSH_COMMAND'

const NAMES_GITHUB =
  '2>/dev/null </dev/null | grep -qiE "^hostname (.*[.])?github[.]com[.]?[[:space:]]*$"'

// Asked where the person's own command would really connect, so no spelling, rule or alias of an address
// gets past; plain ssh answers for one that doesn't know -G. Git asks with -G first, whether this is
// OpenSSH; for GitHub it is, so that Git goes on to the sentence. Windows' ssh ends its lines with CR.
const NO_KEY_FOR_GITHUB = [
  `s() { c="\${${PERSONS_SSH_ENV}:-$(git config core.sshCommand)}"`,
  'if [ -n "$c" ]; then eval "$c \\"\\$@\\""; else "${GIT_SSH:-ssh}" "$@"; fi; }',
  `f() { if { s -G "$@" || ssh -G "$@"; } ${NAMES_GITHUB}`,
  'then if [ "$1" = -G ]; then return 0; fi',
  'echo "This bot never uses the SSH key of this computer for GitHub. Use the https address. After its task, start this chat again to go on with your own key." >&2; return 1; fi',
  's "$@"; }',
  'f'
].join('; ')

/** Git's way to SSH for a bot that is never its person; in `env`, the chat's own. */
export function neverPersonSshEnv(
  env: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  return env.GIT_SSH_COMMAND === NO_KEY_FOR_GITHUB
    ? {}
    : { GIT_SSH_COMMAND: NO_KEY_FOR_GITHUB, [PERSONS_SSH_ENV]: env.GIT_SSH_COMMAND ?? '' }
}

const ASKS_NOBODY = [
  `f() { if [ "$1" != -G ] && s -G "$@" ${NAMES_GITHUB}`,
  'then s -o BatchMode=yes "$@"; else s "$@"; fi; }',
  'f'
].join('; ')

/** Git's way to SSH for a person's own bot: their own command and keys, but GitHub's fail where they
 *  would ask for a passphrase. One that doesn't know -G runs as it is. In `env`, the chat's own. */
export function neverAskingSshEnv(
  env: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const own = env.GIT_SSH_COMMAND
  if (own?.endsWith(ASKS_NOBODY) || own === NO_KEY_FOR_GITHUB) {
    return {}
  }
  const run = own
    ? `${own} "$@"`
    : 'c="$(git config core.sshCommand)"; if [ -n "$c" ]; then eval "$c \\"\\$@\\""; else "${GIT_SSH:-ssh}" "$@"; fi'
  // A line of its own: the person's command may end in a comment.
  return { GIT_SSH_COMMAND: `s() { ${run}\n}; ${ASKS_NOBODY}` }
}
