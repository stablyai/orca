import { APP_NAME, brandName } from './branding'
import { MAIN_DISPLAY_PHRASES } from './main-display-phrases'
import { ORCA_FIRST_MAIN_PHRASES } from './main-display-phrases-orca-first'
import { RENDERER_DISPLAY_PHRASES } from './renderer-display-phrases'

// Fixed parts of Orca's untranslated messages that the apps show. Exact phrases, so a path, project or bot
// that happens to be called Orca is never renamed.
export const ORCA_DISPLAY_PHRASES: readonly string[] = [
  // Remote hosts
  'Remote Orca runtime',
  'remote Orca runtime',
  'This remote Orca server does not support',
  'This Orca server can',
  'No Orca server is running on',
  'requires a newer Orca server',
  'require a newer Orca server',
  'Update the Orca server to filter by host',
  'needs a newer Orca to',
  'Update Orca on',
  'Update this Orca client before',
  'This Orca client is too old',
  'The selected Orca server is too old',
  'The Orca version running this workspace',
  'This host runs an older Orca that',
  'an automation list Orca could not read',
  'Orca runs on that host, so it does not',
  'This build cannot read Orca workspace state',
  'Orca disconnected. Try again',
  'Remote Orca servers.',
  'Remote Orca Servers.',
  'so Orca left it alone',
  'which Orca no longer opens from Windows',
  'Remove it from Orca (',
  'or remove them from Orca.',
  "so Orca didn't start this terminal",
  "Orca couldn't check whether the WSL distro",
  'No Orca desktop is sharing its browser',
  'The desktop needs an Orca version that',
  'Install the Orca desktop app',
  // Terminals and workspaces
  'Orca opened this terminal at the workspace root',
  'Orca could not save this terminal session',
  'Orca requires a pty device',
  'either in Orca or another program',
  'with your Orca CLI',
  'so Orca can attach a stable UUID',
  'Orca has not yet confirmed that this chat',
  'Orca left it in place',
  'Orca cannot confirm the checkout at',
  'Save or close them in Orca, then',
  "so Orca can't see or control windows",
  "isn't a site Orca can import",
  // Bots and connectors
  'Orca Cloud',
  'in Orca on your computer',
  'in Orca on their computer',
  'Create it from New bot in Orca.',
  'on your page in Orca.',
  'It may still finish. Check Orca.',
  'Turn it back on in Orca.',
  'Ask your owner to add it in Orca.',
  'Ask your owner to choose one in Orca.',
  'Copy its URL from Orca on a computer',
  "Orca couldn't read gh's sign-in",
  // Plugins
  'older Orca releases cannot read it',
  'Orca derives it from the repository owner',
  'is reserved for official Orca plugins',
  'Orca refuses URLs that carry credentials',
  'Orca has not checked it',
  'this plugin is not from Orca and Orca has not checked this repository',
  // Wordings many src/main messages share
  ...MAIN_DISPLAY_PHRASES,
  ...ORCA_FIRST_MAIN_PHRASES,
  ...RENDERER_DISPLAY_PHRASES
]

const BRANDED = new Map<string, string>(ORCA_DISPLAY_PHRASES.map((p) => [p, brandName(p)]))
const ALTERNATIVES = [...ORCA_DISPLAY_PHRASES]
  .sort((a, b) => b.length - a.length)
  .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|')
// "Orca can't be deleted" is about something the user named Orca.
const PHRASES = new RegExp(`(?:${ALTERNATIVES})(?! be\\b)`, 'g')

/** A message as the user reads it. Call it only where text is shown: code compares and stores the original. */
export function brandDisplayText(text: string): string {
  return text.includes('Orca') ? text.replace(PHRASES, (phrase) => BRANDED.get(phrase)!) : text
}

/** Orca's own entries in bot activity carry the name "Orca"; people and bots keep theirs. */
export function brandActorName(name: string, actor: { kind: string }): string {
  return actor.kind === 'orca' ? APP_NAME : name
}
