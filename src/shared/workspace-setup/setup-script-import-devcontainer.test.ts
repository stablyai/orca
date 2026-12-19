import { describe, expect, it } from 'vitest'
import { inspectDevcontainerConfig } from './setup-script-import-devcontainer'

function readConfig(config: Record<string, unknown>) {
  return async (path: string) =>
    path === '.devcontainer/devcontainer.json' ? JSON.stringify(config) : null
}

describe('inspectDevcontainerConfig', () => {
  it('keeps a single lifecycle command as written', async () => {
    const candidate = await inspectDevcontainerConfig(
      readConfig({ postCreateCommand: 'cd web && npm ci' })
    )
    expect(candidate?.setup).toBe('cd web && npm ci')
  })

  it('runs each named command from the workspace folder', async () => {
    const candidate = await inspectDevcontainerConfig(
      readConfig({
        postCreateCommand: { server: 'cd server && npm ci', web: 'cd web && npm ci' }
      })
    )
    expect(candidate?.setup).toBe('(\ncd server && npm ci\n)\n(\ncd web && npm ci\n)')
  })

  it('keeps one lifecycle command from changing the next one’s directory', async () => {
    const candidate = await inspectDevcontainerConfig(
      readConfig({ onCreateCommand: 'cd tools && ./bootstrap.sh', postCreateCommand: 'npm ci' })
    )
    expect(candidate?.setup).toBe('(\ncd tools && ./bootstrap.sh\n)\n(\nnpm ci\n)')
  })
})
