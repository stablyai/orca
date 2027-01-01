// A tool's editor draft: the desktop's Edit tool dialog and the phone's Edit page fill and save it alike.
import { createNonSecureContextUuid as createUuid } from '../../identifiers/non-secure-context-uuid'
import {
  BOT_TOOL_TEXT_MAX_LENGTH,
  botToolInputError,
  botToolUrlOrigin,
  type BotToolInput,
  type BotToolDetails,
  type BotToolServer
} from '../../bot-tools'
import { withoutPastedWindowsPathWrapping } from '../../file-access/typed-wsl-host-path'
import { toolInputHostCopyText } from '../../host-copy/tool-input-host-copy'
import type { CopyTranslate } from '../../i18n/english-translate'
import { botFailure, botFailureText } from '../core/bot-failure-copy'

export type SecretDraft = {
  id: string
  key: string
  value: string
  /** The name the server keeps this row's saved value under, so renaming back keeps it. */
  savedKey?: string
}
export const hasSavedValue = (
  row: Pick<SecretDraft, 'key' | 'savedKey'>,
  kind: 'header' | 'env'
): boolean =>
  // A header's name ignores case, as `botToolInputError` reads it: only its case changed, so keep the value.
  kind === 'header'
    ? row.key.toLowerCase() === row.savedKey?.toLowerCase()
    : row.key === row.savedKey
export type BotToolDraft = {
  name: string
  mode: 'url' | 'command'
  url: string
  command: string
  args: { id: string; value: string }[]
  headers: SecretDraft[]
  env: SecretDraft[]
}
export const emptyBotToolDraft = (): BotToolDraft => ({
  name: '',
  mode: 'url',
  url: '',
  command: '',
  args: [],
  headers: [],
  env: []
})
export function draftFromServer(server: BotToolServer | BotToolDetails['server']): BotToolDraft {
  const draft = { ...emptyBotToolDraft(), name: server.name }
  const rows = (
    values: Record<string, string> | { key: string; configured: boolean }[] | undefined
  ): SecretDraft[] =>
    Array.isArray(values)
      ? values.map(({ key, configured }) => ({
          id: createUuid(),
          key,
          value: '',
          savedKey: configured ? key : undefined
        }))
      : Object.entries(values ?? {}).map(([key, value]) => ({ id: createUuid(), key, value }))
  return 'url' in server
    ? { ...draft, url: server.url, headers: rows(server.headers) }
    : {
        ...draft,
        mode: 'command',
        command: server.command,
        args: server.args.map((value) => ({ id: createUuid(), value })),
        env: rows(server.env)
      }
}
export function botToolDraftInput(draft: BotToolDraft): BotToolInput {
  const rows = (values: SecretDraft[], kind: 'header' | 'env') =>
    values.map((row) =>
      hasSavedValue(row, kind) && row.value === ''
        ? { key: row.key, keep: true as const }
        : { key: row.key, value: row.value }
    )
  return draft.mode === 'url'
    ? {
        name: draft.name,
        url: draft.url,
        transport: 'http',
        headers: rows(draft.headers, 'header')
      }
    : {
        name: draft.name,
        command: draft.command,
        args: draft.args.map((arg) => arg.value),
        env: rows(draft.env, 'env')
      }
}
/** Why the draft can't be saved, in the reader's words; null when it can. */
export function botToolDraftError(
  draft: BotToolDraft,
  platform: NodeJS.Platform,
  t: CopyTranslate,
  saved?: BotToolDetails
): string | null {
  const remote = draft.mode === 'url'
  const rows = remote ? draft.headers : draft.env
  if (rows.some((row) => row.value.length > BOT_TOOL_TEXT_MAX_LENGTH)) {
    return t(
      'settings.bots.tools.details.valueTooLong',
      'This value is too long (4,096 characters at most).'
    )
  }
  const validationError = botToolInputError(botToolDraftInput(draft), platform)
  if (validationError) {
    return toolInputHostCopyText(validationError, t)
  }
  if (saved && rows.some((row) => hasSavedValue(row, remote ? 'header' : 'env') && !row.value)) {
    const previous = saved.server
    const unchanged = remote
      ? 'url' in previous && botToolUrlOrigin(previous.url) === botToolUrlOrigin(draft.url)
      : // Why both: the host drops pasted "Copy as path" quotes, and an older host returns them.
        'command' in previous &&
        withoutPastedWindowsPathWrapping(previous.command).trim() ===
          withoutPastedWindowsPathWrapping(draft.command).trim()
    if (!unchanged) {
      return botFailureText(botFailure('toolDestinationChanged'), t)
    }
  }
  return null
}
