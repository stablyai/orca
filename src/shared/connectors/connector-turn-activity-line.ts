import { redactBotText, withoutUnsafeText } from '../bots/bot-text-scan'
import { isCommandToolName } from '../native-chat/tools/native-chat-tool-activity'
import {
  nativeChatFullCommand,
  nativeChatToolInputText
} from '../native-chat/tools/native-chat-tool-input-text'
import {
  describeToolInput,
  summarizeToolInput,
  toolInputCommand
} from '../native-chat/tools/native-chat-tool-summary'
import { CONNECTOR_TURN_ACTIVITY_LIMITS } from './connector-turn-activity-contract'
import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import { redactLocalPaths } from './slack-local-paths'

// What a tool is doing, in words a thread's readers follow without knowing the tool. Keys are tool
// names lowercased with separators dropped (read_file, ReadFile and Read.File are one).
const TOOL_VERBS: Record<string, string> = {
  read: 'Reading',
  readfile: 'Reading',
  view: 'Reading',
  viewimage: 'Looking at',
  edit: 'Editing',
  multiedit: 'Editing',
  write: 'Writing',
  writefile: 'Writing',
  applypatch: 'Editing',
  strreplace: 'Editing',
  notebookedit: 'Editing',
  grep: 'Searching for',
  glob: 'Looking for',
  search: 'Searching for',
  ls: 'Listing',
  list: 'Listing',
  webfetch: 'Reading',
  websearch: 'Searching the web for',
  task: 'Handing off:',
  agent: 'Handing off:'
}

const PLAN_TOOLS = new Set(['todowrite', 'updateplan', 'updatesteps'])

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
export function connectorTurnActivityStepTitle(content: string): string {
  return clipActivityText(shareableText(content)) || ACTIVITY_STEP_LEFT_OUT
}

/** One line without mentions or the markup any chat app reads. */
function plainWords(text: string): string {
  return text
    .replaceAll('@', ' ')
    .replace(/[<>`*~|[\]]|(?<![a-z0-9])_+|_+(?![a-z0-9])/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s#+-]+/, '')
    .trim()
}

/** The agent's words for a command, read for secrets again once markup no longer splits them. */
function commandWords(description: string): string {
  const line = withoutUnsafeText(description).replace(/\s+/g, ' ')
  return shareableText(plainWords(shareableText(line)))
}

/** A shell command a call runs, with what the agent said it is for. */
export type ConnectorTurnCommand = { description?: string }

/** Set when the call's name or input preview would show the shell command it runs. */
export function connectorTurnCommand(
  name: string,
  input: unknown
): ConnectorTurnCommand | undefined {
  const command = toolInputCommand(input)
  const key = toolKey(name)
  const showsCommand =
    isCommandToolName(name) ||
    (TOOL_VERBS[key] !== undefined && describeToolInput(input) === command) ||
    // Some agents title a call with its command instead of naming the tool.
    (!key.startsWith('mcp') && (name === command || !/^[\w.:/-]+$/.test(name)))
  if (!command || !showsCommand) {
    return undefined
  }
  const description = nativeChatToolInputText(input, 'description')
  return description &&
    summarizeToolInput(commandWords(description)) !==
      summarizeToolInput(commandWords(nativeChatFullCommand(input) ?? ''))
    ? { description }
    : {}
}

/**
 * The line a thread shows for the tool a turn is inside ("Reading slack-edge.ts"), from the status
 * row's tool name and input preview. A command is never shown, only what the agent said it is for.
 * Local paths become file names, and inputs that look like secrets are left out.
 */
export function connectorTurnActivityLine(
  toolName: string | undefined,
  toolInput: string | undefined,
  command?: ConnectorTurnCommand
): string | undefined {
  const name = toolName?.trim()
  if (!name) {
    return undefined
  }
  if (command || isCommandToolName(name)) {
    return clipActivityText(commandWords(command?.description ?? '')) || 'Running a command'
  }
  const input = (toolInput ?? '').trim().split(/\r?\n/, 1)[0]!.trim()
  const detail = shareableText(input)
  const key = toolKey(name)
  let line: string
  if (PLAN_TOOLS.has(key)) {
    line = 'Updating the plan'
  } else if (key.startsWith('mcp')) {
    // mcp__server__tool: the server is what a reader knows.
    const [, rawServer, rawTool] = name.split('__')
    const server = rawServer ? shareableText(rawServer) : ''
    const tool = rawTool ? shareableText(rawTool.replaceAll('_', ' ')) : ''
    line = server ? `Using ${server}${tool ? ` (${tool})` : ''}` : 'Using a tool'
  } else {
    const verb = TOOL_VERBS[key]
    if (verb && detail) {
      line = `${verb} ${detail}`
    } else {
      // A call with no input and a title for a name may be titled with its command.
      const safeName = input || !/\s/.test(name) ? shareableText(name) : ''
      line = safeName ? `Using ${safeName}` : 'Using a tool'
    }
  }
  return clipActivityText(line)
}
