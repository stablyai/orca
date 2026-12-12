import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import * as z from 'zod'
import { PausedAccountsSchema, type PausedAccounts } from './paused-accounts'

export type SwitchingSettings = {
  automaticAccountSwitching?: boolean
  pausedAccounts?: PausedAccounts
}

export function parseSwitchingSettings(value: unknown): SwitchingSettings {
  const parsed = z
    .strictObject({
      automaticAccountSwitching: z.boolean().optional(),
      pausedAccounts: PausedAccountsSchema.strict().optional()
    })
    .safeParse(value)
  if (
    !parsed.success ||
    Object.values(parsed.data.pausedAccounts ?? {}).some((ids) =>
      ids?.some((id) => !id || id.trim() !== id)
    )
  ) {
    throw new Error(
      'Invalid automatic account switching settings. Use a boolean and provider lists of saved account IDs.'
    )
  }
  return parsed.data
}

export async function readSwitchingFile(
  path: string,
  allowMissing = false
): Promise<SwitchingSettings> {
  if (!isAbsolute(path)) {
    throw new Error('ORCA_ACCOUNT_SWITCHING_FILE must be an absolute path.')
  }
  let contents: string
  try {
    contents = await readFile(path, 'utf8')
  } catch (error) {
    if (allowMissing && error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return {}
    }
    throw error
  }
  return parseSwitchingSettings(JSON.parse(contents))
}

export function switchingUpdate(settings: SwitchingSettings): SwitchingSettings {
  // Store updates merge provider keys. A declared map replaces the whole list, even when empty.
  return settings.pausedAccounts
    ? {
        ...settings,
        pausedAccounts: { claude: [], codex: [], antigravity: [], ...settings.pausedAccounts }
      }
    : settings
}
