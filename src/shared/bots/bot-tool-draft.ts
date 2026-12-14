// A tool's editor draft: the desktop's Edit tool dialog and the phone's Edit page fill and save it alike.
import { createNonSecureContextUuid as createUuid } from '../identifiers/non-secure-context-uuid'
import {
  botToolInputError,
  botToolUrlOrigin,
  type BotToolInput,
  type BotToolDetails,
  type BotToolServer
} from '../bot-tools'
import type { CopyTranslate } from '../i18n/english-translate'
import { botFailure, botFailureText } from './bot-failure-copy'

export type SecretDraft = {
  id: string
  key: string
  value: string
  /** The name the server keeps this row's saved value under, so renaming back keeps it. */
  savedKey?: string
}
export const hasSavedValue = (row: SecretDraft): boolean => row.key === row.savedKey
export type BotToolDraft = {
  name: string
  mode: 'url' | 'command'
  url: string
  command: string
  args: { id: string; value: string }[]
  headers: SecretDraft[]
  env: SecretDraft[]
  /** The owner lets this URL tool reach a sign-in server on a private address. */
  allowPrivateAuthServer: boolean
}
export const emptyBotToolDraft = (): BotToolDraft => ({
  name: '',
  mode: 'url',
  url: '',
  command: '',
  args: [],
  headers: [],
  env: [],
  allowPrivateAuthServer: false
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
    ? {
        ...draft,
        url: server.url,
        headers: rows(server.headers),
        allowPrivateAuthServer: server.allowPrivateAuthServer === true
      }
    : {
        ...draft,
        mode: 'command',
        command: server.command,
        args: server.args.map((value) => ({ id: createUuid(), value })),
        env: rows(server.env)
      }
}
export function botToolDraftInput(draft: BotToolDraft): BotToolInput {
  const rows = (values: SecretDraft[]) =>
    values.map((row) =>
      hasSavedValue(row) && row.value === ''
        ? { key: row.key, keep: true as const }
        : { key: row.key, value: row.value }
    )
  return draft.mode === 'url'
    ? {
        name: draft.name,
        url: draft.url,
        transport: 'http',
        headers: rows(draft.headers),
        allowPrivateAuthServer: draft.allowPrivateAuthServer
      }
    : {
        name: draft.name,
        command: draft.command,
        args: draft.args.map((arg) => arg.value),
        env: rows(draft.env)
      }
}
/** Why the draft can't be saved, in the reader's words; null when it can. */
export function botToolDraftError(
  draft: BotToolDraft,
  platform: NodeJS.Platform,
  t: CopyTranslate,
  saved?: BotToolDetails
): string | null {
  const validationError = botToolInputError(botToolDraftInput(draft), platform, t)
  if (validationError) {
    return validationError
  }
  const remote = draft.mode === 'url'
  const rows = remote ? draft.headers : draft.env
  if (saved && rows.some((row) => hasSavedValue(row) && !row.value)) {
    const previous = saved.server
    const unchanged = remote
      ? 'url' in previous && botToolUrlOrigin(previous.url) === botToolUrlOrigin(draft.url)
      : 'command' in previous && previous.command === draft.command
    if (!unchanged) {
      return botFailureText(botFailure('toolDestinationChanged'), t)
    }
  }
  return null
}
