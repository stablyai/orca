import type { CopyTranslate } from '../i18n/english-translate'

/** Why a pasted server or a tool's fields can't be used, part of HOST_COPY. */
export const TOOL_INPUT_HOST_COPY = {
  toolPasteNotConfig:
    'Paste a server URL or start command, or enter the configuration in Edit details.',
  toolPasteBadUrl: 'Use an HTTP or HTTPS URL without embedded credentials.',
  toolPasteBadCommand:
    'Use a single start command with balanced quotes, or enter the details manually. Shell expressions are not supported.',
  mcpPasteBadCommand:
    'Put the values themselves in the mcp add command: Orca can’t fill in $VARIABLES or other shell expressions.',
  mcpPasteUnsupported:
    'Orca can’t add this server as written: it uses SSE, its own OAuth client, or a value read from the environment.',
  mcpPasteBadAddCommand: 'Check the mcp add command: a name and a URL or command.',
  mcpPasteBadJson: 'Check the pasted JSON: it doesn’t parse.',
  mcpPasteNone:
    'Orca found no server it can add. SSE servers, servers with their own OAuth client or tool filters, and values read from the environment (${VAR}) aren’t supported.',
  toolInputInvalid: 'Enter a valid server name and URL or executable.',
  toolInputNamesRepeat: 'Each header or environment name must be unique.',
  toolInputRowInvalid: 'Enter a valid name and value for every row, or remove the row.'
} as const

export type ToolInputHostCopyCode = keyof typeof TOOL_INPUT_HOST_COPY

/** A paste or field refusal in the reader's language; null for any other code. */
export function toolInputHostCopyText(code: ToolInputHostCopyCode, t: CopyTranslate): string
export function toolInputHostCopyText(code: string, t: CopyTranslate): string | null
export function toolInputHostCopyText(code: string, t: CopyTranslate): string | null {
  switch (code) {
    case 'toolPasteNotConfig':
      return t('bots.tools.paste.notConfig', TOOL_INPUT_HOST_COPY.toolPasteNotConfig)
    case 'toolPasteBadUrl':
      return t('bots.tools.paste.badUrl', TOOL_INPUT_HOST_COPY.toolPasteBadUrl)
    case 'toolPasteBadCommand':
      return t('bots.tools.paste.badCommand', TOOL_INPUT_HOST_COPY.toolPasteBadCommand)
    case 'mcpPasteBadCommand':
      return t('mcpServers.paste.badCommand', TOOL_INPUT_HOST_COPY.mcpPasteBadCommand)
    case 'mcpPasteUnsupported':
      return t('mcpServers.paste.unsupported', TOOL_INPUT_HOST_COPY.mcpPasteUnsupported)
    case 'mcpPasteBadAddCommand':
      return t('mcpServers.paste.badAddCommand', TOOL_INPUT_HOST_COPY.mcpPasteBadAddCommand)
    case 'mcpPasteBadJson':
      return t('mcpServers.paste.badJson', TOOL_INPUT_HOST_COPY.mcpPasteBadJson)
    case 'mcpPasteNone':
      return t('mcpServers.paste.none', TOOL_INPUT_HOST_COPY.mcpPasteNone)
    case 'toolInputInvalid':
      return t('bots.tools.input.invalid', TOOL_INPUT_HOST_COPY.toolInputInvalid)
    case 'toolInputNamesRepeat':
      return t('bots.tools.input.namesRepeat', TOOL_INPUT_HOST_COPY.toolInputNamesRepeat)
    case 'toolInputRowInvalid':
      return t('bots.tools.input.rowInvalid', TOOL_INPUT_HOST_COPY.toolInputRowInvalid)
    default:
      return null
  }
}
