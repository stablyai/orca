import type { NativeChatMcpIdentity } from './native-chat-tool-identity'
/** Share category glyphs across lifecycle states; change tone/failure marks only, preserving identity.
 * Glyphs are decorative: render the identifying tool word alongside them, never alone. */
import { EDIT_TOOL_NAMES } from './native-chat-diff'
import { isCommandToolName } from './native-chat-tool-activity'
import { toolFilePath, toolInputCommand } from './native-chat-tool-summary'
import { nativeChatFullCommand } from './native-chat-tool-input-text'
import { isRasterImagePath } from '../../file-preview/file-preview-kind'
import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'
import { parseOrcaBrowserCommand } from '../../browser/automation/orca-browser-cli-commands'

export type NativeChatToolCategory =
  | 'read'
  | 'search'
  | 'listFiles'
  /** A shell command that ran unclassified — Codex's own word for one. */
  | 'unknown'
  | 'fileChange'
  | 'webSearch'
  /** A shell command that drove Orca's browser through its CLI. */
  | 'browser'
  | 'mcpToolCall'
  | 'subAgentActivity'
  | 'todoList'
  /** Outside this vocabulary; distinct from unknown, which specifically means an unclassified shell command. */
  | 'other'

/** Shared lucide ids resolve in lucide-react and lucide-react-native. */
export type NativeChatToolIconName =
  | 'eye'
  | 'search'
  | 'folder'
  | 'square-terminal'
  | 'pencil'
  | 'globe'
  | 'plug'
  | 'bot'
  | 'list-checks'
  | 'wrench'
  /** Pending-question glyph shares the aligned slot but names no tool category. */
  | 'message-square-more'
  /** The reasoning row's glyph, carried for the same aligned slot; it names no tool category. */
  | 'brain'

export const NATIVE_CHAT_TOOL_ICON_NAMES: Record<NativeChatToolCategory, NativeChatToolIconName> = {
  read: 'eye',
  search: 'search',
  listFiles: 'folder',
  unknown: 'square-terminal',
  fileChange: 'pencil',
  webSearch: 'globe',
  browser: 'globe',
  mcpToolCall: 'plug',
  subAgentActivity: 'bot',
  todoList: 'list-checks',
  other: 'wrench'
}

/** Classify rendered row words, not protocol types; reuse shared edit/command sets.
 * Map avoids truthy inherited object keys such as __proto__. */
const CATEGORY_BY_ROW_WORD = new Map<string, NativeChatToolCategory>([
  // Codex's classified shell rows.
  ['read', 'read'],
  // Antigravity's file reads; Qwen Code and Grok also name theirs read_file.
  ['read_file', 'read'],
  ['view_file', 'read'],
  ['search', 'search'],
  ['list', 'listFiles'],
  // Antigravity's search, listing and web tools. Qwen Code and Gemini CLI also send
  // grep_search, and Grok sends list_dir.
  ['grep_search', 'search'],
  ['find_by_name', 'search'],
  ['list_dir', 'listFiles'],
  ['search_web', 'webSearch'],
  ['read_url_content', 'webSearch'],
  // Rollout shell names classify glyphs here; the activity set separately controls live-row wording.
  ['exec', 'unknown'],
  ['local_shell', 'unknown'],
  // Codex Diff is a projection, absent from input-carrying edit-tool names.
  ['diff', 'fileChange'],
  // Claude's tool names, which its lane renders verbatim.
  ['grep', 'search'],
  ['glob', 'search'],
  // Claude Task lasts through child execution; Codex spawn_agent returns at launch, so only its roster represents ongoing work.
  ['task', 'subAgentActivity'],
  // Claude's transcript alias of Task.
  ['agent', 'subAgentActivity'],
  // OpenCode 2.x's name for its task tool.
  ['subagent', 'subAgentActivity'],
  // Antigravity's: it lasts while its subagent answers.
  ['invoke_subagent', 'subAgentActivity'],
  ['webfetch', 'webSearch'],
  // Grok and GitHub Copilot emit snake_case web_fetch.
  ['web_fetch', 'webSearch'],
  ['todowrite', 'todoList'],
  ['update_plan', 'todoList'],
  // Antigravity's plan tool; its manage_task and schedule stay uncategorized and get their verbs from the row label.
  ['update_steps', 'todoList'],
  ['web search', 'webSearch'],
  ['websearch', 'webSearch'],
  ['web_search', 'webSearch']
])

/** Use edit-only names: isEditToolName also admits command inputs that quote patches, which remain shell activity. */
const EDIT_ROW_WORDS = new Set([...EDIT_TOOL_NAMES].map((name) => name.toLowerCase()))

/** MCP tools arrive as `mcp__<server>__<tool>` and the row is named after the
 *  tool, so only the prefix identifies one. */
const MCP_TOOL_PREFIX = 'mcp__'

export type NativeChatToolCategoryCall = {
  name: string
  mcpIdentity?: NativeChatMcpIdentity
  input?: unknown
}

// A run's header, icon and rows all classify the same call on every render; parse it once.
const browserCommandByInput = new WeakMap<object, boolean>()

function runsOrcaBrowserCommand(input: unknown): boolean {
  const cached =
    input !== null && typeof input === 'object' ? browserCommandByInput.get(input) : undefined
  if (cached !== undefined) {
    return cached
  }
  const command = nativeChatFullCommand(input)
  const runs = command !== null && parseOrcaBrowserCommand(command) !== null
  if (input !== null && typeof input === 'object') {
    browserCommandByInput.set(input, runs)
  }
  return runs
}

/** Devin names its read call by a display title (`Read file`) instead of `read`; its input's
 *  absolute raster path identifies the read like any other read tool's row word. */
function isRasterReadCall(
  rowWord: string,
  mcpIdentity: NativeChatMcpIdentity | undefined,
  input: unknown
): boolean {
  if (
    rowWord.trim().toLowerCase() !== 'read file' ||
    mcpIdentity ||
    nativeChatFullCommand(input) !== null
  ) {
    return false
  }
  const path = toolFilePath(input)
  return path !== null && isRuntimePathAbsolute(path) && isRasterImagePath(path)
}

/** The category a row word names, or null when the lane emitted something this
 *  vocabulary doesn't model yet. A command tool's input can narrow it to `browser`. */
export function nativeChatToolCategory(
  rowWord: string,
  mcpIdentity?: NativeChatMcpIdentity,
  input?: unknown
): NativeChatToolCategory | null {
  const word = rowWord.trim().toLowerCase()
  if (word.startsWith(MCP_TOOL_PREFIX) || (mcpIdentity?.server && mcpIdentity.tool)) {
    return 'mcpToolCall'
  }
  // Commands can carry patches without applying them; command identity takes precedence over edit vocabulary.
  if (isCommandToolName(word)) {
    return runsOrcaBrowserCommand(input) ? 'browser' : 'unknown'
  }
  const category =
    CATEGORY_BY_ROW_WORD.get(word) ?? (EDIT_ROW_WORDS.has(word) ? 'fileChange' : null)
  return category ?? (isRasterReadCall(rowWord, mcpIdentity, input) ? 'read' : null)
}

/** Unknown words retain generic aligned glyphs; reserve terminal claims for calls proven to run commands. */
export function nativeChatToolIconName(
  rowWord: string,
  mcpIdentity?: NativeChatMcpIdentity,
  input?: unknown
): NativeChatToolIconName {
  return NATIVE_CHAT_TOOL_ICON_NAMES[nativeChatToolCategory(rowWord, mcpIdentity, input) ?? 'other']
}

/** Use a category only when every call shares it; mixed/empty runs return null. */
export function nativeChatToolRunCategory(
  calls: readonly NativeChatToolCategoryCall[]
): NativeChatToolCategory | null {
  let shared: NativeChatToolCategory | null = null
  for (const call of calls) {
    const category = nativeChatToolCategory(call.name, call.mcpIdentity, call.input) ?? 'other'
    if (shared !== null && shared !== category) {
      return null
    }
    shared = category
  }
  return shared
}

/** Shared-category glyph, generic for mixed runs, or null for empty headers. */
export function nativeChatToolRunIconName(
  calls: readonly NativeChatToolCategoryCall[]
): NativeChatToolIconName | null {
  if (calls.length === 0) {
    return null
  }
  return NATIVE_CHAT_TOOL_ICON_NAMES[nativeChatToolRunCategory(calls) ?? 'other']
}

/** Mobile terminal/wrench classification needs input: Codex read/search/list shell rows can share lowercased names with non-shell Claude tools.
 * The retained raw command proves shell execution; Claude Read carries a path only. */
export function isShellActivityToolCall(call: { name: string; input?: unknown }): boolean {
  return isCommandToolName(call.name) || toolInputCommand(call.input) !== null
}
