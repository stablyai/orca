import { redactBotText, withoutUnsafeText } from '../bots/sharing/bot-text-scan'
import { englishTranslate, type CopyTranslate } from '../i18n/english-translate'
import { isCommandToolName } from '../native-chat/tools/native-chat-tool-activity'
import { nativeChatCommandDescription } from '../native-chat/tools/native-chat-tool-input-text'
import { describeToolInput, toolInputCommand } from '../native-chat/tools/native-chat-tool-summary'
import {
  CONNECTOR_TURN_ACTIVITY_LIMITS,
  type ConnectorOwnActivity
} from './connector-turn-activity-contract'
import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import { redactLocalPaths } from './slack-local-paths'

const CONNECTOR_TURN_ACTIVITY_COPY = {
  Searching: ['searching', 'Searching'],
  'Asking a helper': ['askingHelper', 'Asking a helper'],
  'Running a command': ['runningCommand', 'Running a command'],
  'Updating the plan': ['updatingPlan', 'Updating the plan'],
  'Using a tool': ['usingTool', 'Using a tool'],
  Using: ['using', 'Using {{detail}}'],
  Reading: ['reading', 'Reading {{detail}}'],
  'Looking at': ['lookingAt', 'Looking at {{detail}}'],
  Editing: ['editing', 'Editing {{detail}}'],
  Writing: ['writing', 'Writing {{detail}}'],
  Listing: ['listing', 'Listing {{detail}}']
} as const satisfies Record<ConnectorOwnActivity['line'], readonly [string, string]>

// What a tool is doing, in words a thread's readers follow without knowing the tool. Keys are tool
// names lowercased with separators dropped (read_file, ReadFile and Read.File are one).
const TOOL_VERBS = new Map<string, ConnectorOwnActivity['line']>([
  ['read', 'Reading'],
  ['readfile', 'Reading'],
  ['view', 'Reading'],
  ['viewfile', 'Reading'],
  ['viewimage', 'Looking at'],
  ['edit', 'Editing'],
  ['editfile', 'Editing'],
  ['multiedit', 'Editing'],
  ['write', 'Writing'],
  ['writefile', 'Writing'],
  ['writetofile', 'Writing'],
  ['applypatch', 'Editing'],
  ['strreplace', 'Editing'],
  ['searchreplace', 'Editing'],
  ['replacefilecontent', 'Editing'],
  ['multireplacefilecontent', 'Editing'],
  ['notebookedit', 'Editing'],
  ['ls', 'Listing'],
  ['list', 'Listing'],
  ['listdir', 'Listing'],
  ['listdirectory', 'Listing'],
  ['webfetch', 'Reading'],
  ['readurlcontent', 'Reading']
])

// Steps whose input is somebody's words (a search, a helper's task): said without it. Same keys.
const FIXED_LINES = new Map([
  ...[
    'grep',
    'glob',
    'search',
    'grepsearch',
    'findbyname',
    'searchfiles',
    'searchfilecontent',
    'websearch',
    'searchweb',
    'googlewebsearch'
  ].map((key) => [key, 'Searching'] as const),
  ...[
    'task',
    'agent',
    'subagent',
    'spawnagent',
    'spawnsubagent',
    'invokesubagent',
    'delegatetask',
    'sendinput',
    'followuptask'
  ].map((key) => [key, 'Asking a helper'] as const)
])

const PLAN_TOOLS = new Set(['todowrite', 'updateplan', 'updatesteps'])

// Anything else is a title, which some agents fill with the command itself.
const PLAIN_TOOL_NAME = /^[\w.:-]+$/

// JSON preview of an input with no known target; it can hold file contents. Not a `[id].tsx` path.
const SERIALIZED_INPUT = /^(?:\{["}]|\[["{\]])/

const toolKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '')

/** One line within the activity text limit. */
export function clipActivityText(text: string): string {
  const max = CONNECTOR_TURN_ACTIVITY_LIMITS.maxActivityTextChars
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length <= max ? line : `${sliceAtCodeUnitLimit(line, max - 1).trimEnd()}…`
}

/** Text a thread's readers may see: URL queries dropped, local paths reduced to file names,
 *  nothing when it looks like it holds a secret. */
function shareableText(text: string): string {
  const { text: shown, leftOut } = redactBotText(text)
  return leftOut === 0 ? redactLocalPaths(shown) : ''
}

export const ACTIVITY_STEP_LEFT_OUT = 'Step left out: it looked like it held a secret'

/** A plan step's title as a thread shows it; the agent writes steps freely, so they are filtered as tool input is. */
export function connectorTurnActivityStepTitle(
  content: string,
  translate: CopyTranslate = englishTranslate
): string {
  return (
    clipActivityText(shareableText(content)) ||
    clipActivityText(translate('bots.threadActivity.stepLeftOut', ACTIVITY_STEP_LEFT_OUT))
  )
}

/** The agent's words for a command. A mention loses only what makes it notify; an email address keeps its @. */
function commandWords(description: string): string {
  return shareableText(withoutUnsafeText(description))
    .replace(/<([@!#][^<>]*)>/g, '$1')
    .replace(/(?<!\w)@(?=\w)/g, '')
}

/** A shell command a call runs, with what the agent said it is for. */
export type ConnectorTurnCommand = { description?: string }

function ownLine(translate: CopyTranslate, line: ConnectorOwnActivity['line'], detail?: string) {
  const [code, fallback] = CONNECTOR_TURN_ACTIVITY_COPY[line]
  const text = clipActivityText(
    translate(`bots.threadActivity.${code}`, fallback, detail ? { detail } : undefined)
  )
  return { text, own: { line, ...(detail ? { detail: clipActivityText(detail) } : {}) } }
}

/** Set when the call's name or input preview would show the shell command it runs. */
export function connectorTurnCommand(
  name: string,
  input: unknown
): ConnectorTurnCommand | undefined {
  const command = toolInputCommand(input)
  const key = toolKey(name)
  const showsCommand =
    isCommandToolName(name) ||
    (TOOL_VERBS.has(key) && describeToolInput(input) === command) ||
    (!key.startsWith('mcp') && (name === command || !PLAIN_TOOL_NAME.test(name)))
  if (!command || !showsCommand) {
    return undefined
  }
  const description = nativeChatCommandDescription(input)
  return description ? { description } : {}
}

/**
 * The line a thread shows for the tool a turn is inside ("Reading slack-edge.ts"), from the status
 * row's tool name and input preview. A command is never shown, only what the agent said it is for.
 * Local paths become file names, and inputs that look like secrets are left out.
 */
export function connectorTurnActivityLine(
  toolName: string | undefined,
  toolInput: string | undefined,
  command?: ConnectorTurnCommand,
  translate: CopyTranslate = englishTranslate
): { text: string; own?: ConnectorOwnActivity } | undefined {
  const name = toolName?.trim()
  if (!name) {
    return undefined
  }
  const key = toolKey(name)
  const fixed = FIXED_LINES.get(key)
  if (fixed) {
    return ownLine(translate, fixed)
  }
  if (command || isCommandToolName(name)) {
    const text = clipActivityText(commandWords(command?.description ?? ''))
    return text ? { text } : ownLine(translate, 'Running a command')
  }
  const input = (toolInput ?? '').trim().split(/\r?\n/, 1)[0]!.trim()
  const detail = shareableText(input)
  if (PLAN_TOOLS.has(key)) {
    return ownLine(translate, 'Updating the plan')
  }
  if (key.startsWith('mcp')) {
    // mcp__server__tool: the server is what a reader knows.
    const [, rawServer, rawTool] = /^mcp__/i.test(name) ? name.split('__') : []
    const server = rawServer ? shareableText(rawServer) : ''
    const tool = rawTool ? shareableText(rawTool.replaceAll('_', ' ')) : ''
    return server
      ? ownLine(translate, 'Using', tool ? `${server} (${tool})` : server)
      : ownLine(translate, 'Using a tool')
  }
  const verb = TOOL_VERBS.get(key)
  if (verb && detail && !SERIALIZED_INPUT.test(input)) {
    return ownLine(translate, verb, detail)
  }
  const safeName = PLAIN_TOOL_NAME.test(name) ? shareableText(name) : ''
  return safeName ? ownLine(translate, 'Using', safeName) : ownLine(translate, 'Using a tool')
}
