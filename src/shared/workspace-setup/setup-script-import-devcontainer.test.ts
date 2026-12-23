import { expect, it } from 'vitest'
import { inspectSetupScriptImportCandidates } from './setup-script-imports'

it('isolates Dev Container object commands in subshells so cd does not leak between entries', async () => {
  const files = new Map([
    [
      '.devcontainer/devcontainer.json',
      JSON.stringify({
        postCreateCommand: {
          frontend: 'cd frontend && npm ci',
          backend: 'cd backend && npm ci'
        }
      })
    ]
  ])

  const candidates = await inspectSetupScriptImportCandidates(async (path) => files.get(path) ?? null)

  expect(candidates).toEqual([
    {
      provider: 'devcontainer',
      label: 'Dev Container',
      files: ['.devcontainer/devcontainer.json'],
      setup: '(\ncd frontend && npm ci\n)\n(\ncd backend && npm ci\n)',
      unsupportedFields: []
    }
  ])
})

it('keeps single Dev Container commands unwrapped', async () => {
  const files = new Map([
    [
      '.devcontainer/devcontainer.json',
      JSON.stringify({
        postCreateCommand: 'npm ci'
      })
    ]
  ])

  const candidates = await inspectSetupScriptImportCandidates(async (path) => files.get(path) ?? null)

  expect(candidates).toEqual([
    {
      provider: 'devcontainer',
      label: 'Dev Container',
      files: ['.devcontainer/devcontainer.json'],
      setup: 'npm ci',
      unsupportedFields: []
    }
  ])
})
