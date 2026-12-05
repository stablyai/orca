// Gemini and agy spell a tool's arguments with capitalised keys — `{"Path": …, "Edits": [{"Target",
// "Replacement"}]}` — while every Orca row reads the spellings the other agents send. Aliasing once
// on the way in keeps the row label, its path link and its diff card working without per-agent
// branches: a call that reads as JSON here is a bug, not a fallback.

const KEY_ALIASES: Readonly<Record<string, string>> = {
  Path: 'file_path',
  FilePath: 'file_path',
  AbsolutePath: 'file_path',
  TargetFile: 'file_path',
  Content: 'content',
  CodeContent: 'content',
  FileText: 'content',
  CommandLine: 'command',
  Command: 'command',
  Query: 'query',
  Pattern: 'pattern',
  Url: 'url',
  URL: 'url',
  Action: 'action',
  TaskId: 'task_id',
  JobId: 'job_id',
  Prompt: 'prompt',
  Reason: 'reason',
  ToolSummary: 'tool_summary',
  toolSummary: 'tool_summary',
  Questions: 'questions',
  Skill: 'skill',
  Role: 'role',
  TypeName: 'type_name',
  Steps: 'steps',
  Title: 'title',
  Explanation: 'description',
  // A rewrite sends the whole file as `Replacement` with no `Edits`; a replacement sends `Target` too.
  Replacement: 'new_string',
  Target: 'old_string',
  Edits: 'edits'
}

/** One entry of an `Edits` array: the text to replace and what replaces it. */
const EDIT_ENTRY_ALIASES: Readonly<Record<string, string>> = {
  Target: 'old_string',
  Replacement: 'new_string',
  OldText: 'old_string',
  NewText: 'new_string'
}

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function aliasKeys(
  source: UnknownRecord,
  aliases: Readonly<Record<string, string>>
): UnknownRecord {
  let changed = false
  const aliased: UnknownRecord = {}
  for (const [key, value] of Object.entries(source)) {
    const next = aliases[key]
    // A canonical spelling already present wins, so an agent sending both keeps its own key.
    if (next === undefined || next in source) {
      aliased[key] = value
      continue
    }
    changed = true
    aliased[next] = next === 'edits' ? aliasEdits(value) : value
  }
  return changed ? aliased : source
}

function aliasEdits(value: unknown): unknown {
  return Array.isArray(value)
    ? value.map((entry) => (isRecord(entry) ? aliasKeys(entry, EDIT_ENTRY_ALIASES) : entry))
    : value
}

/** A tool's input with the capitalised spellings mapped to the ones Orca's rows read. */
export function aliasToolInputKeys(input: unknown): unknown {
  return isRecord(input) ? aliasKeys(input, KEY_ALIASES) : input
}
