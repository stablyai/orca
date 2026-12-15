import { expect, it } from 'vitest'
import { SETUP_SCRIPT_IMPORT_FILE_MAX_BYTES } from './setup-script-import-limits'
import { inspectSetupScriptImportCandidates } from './setup-script-imports'

it('picks the lockfile manager even when the lockfile exceeds the import read cap', async () => {
  const files = new Map([
    ['package.json', '{}'],
    ['pnpm-lock.yaml', 'x'.repeat(SETUP_SCRIPT_IMPORT_FILE_MAX_BYTES + 1)]
  ])
  const candidates = await inspectSetupScriptImportCandidates(
    async (path) => files.get(path) ?? null
  )
  expect(candidates).toEqual([
    {
      provider: 'package-manager',
      label: 'package manager',
      files: ['pnpm-lock.yaml'],
      setup: 'pnpm install',
      unsupportedFields: []
    }
  ])
})
