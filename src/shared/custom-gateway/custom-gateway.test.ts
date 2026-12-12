import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyCustomGatewayKey,
  readCustomGateway
} from '../../main/custom-gateway/custom-gateway-config'
import { customGatewayProblem, withCodexGatewayArgs } from './custom-gateway'

function configDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-'))
  writeFileSync(
    join(dir, 'config.json'),
    JSON.stringify({
      model: 'gw/model-a',
      provider: { gw: { options: { baseURL: 'https://gw.example/v1', apiKey: 'test-key' } } }
    })
  )
  return dir
}

describe('custom gateway', () => {
  it('gives the key only to an agent pointed at the gateway', () => {
    const dir = configDir()
    const own = { ANTHROPIC_BASE_URL: 'https://gw.example' } as Record<string, string>
    const other = { ANTHROPIC_BASE_URL: 'https://other.example' } as Record<string, string>
    applyCustomGatewayKey(own, {}, dir)
    applyCustomGatewayKey(other, {}, dir)
    expect(own.ANTHROPIC_AUTH_TOKEN).toBe('test-key')
    expect(other).toEqual({ ANTHROPIC_BASE_URL: 'https://other.example' })
  })

  it('removes exactly the Codex arguments it added', () => {
    const gateway = readCustomGateway(configDir())
    expect(gateway).not.toBeNull()
    const on = withCodexGatewayArgs('--yolo', gateway!, true)
    expect(withCodexGatewayArgs(on, gateway!, true)).toBe(on)
    expect(withCodexGatewayArgs(on, gateway!, false)).toBe('--yolo')
  })

  it('refuses values a shell could interpret', () => {
    const problem = customGatewayProblem({
      providerId: 'gw',
      baseURL: 'https://gw.example/v1;calc',
      defaultModel: 'model-a'
    })
    expect(problem).not.toBeNull()
  })
})
