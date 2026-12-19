import { expect, it } from 'vitest'
import { botToolNameFromServerInfo, isAutoBotToolName } from './bot-tool-server-name'

const GATEWAY = 'https://gateway.example.com/mcp/abc'

it('replaces only the name Orca made from the URL, or its -N dedupe', () => {
  expect(isAutoBotToolName('gateway-example', GATEWAY)).toBe(true)
  expect(isAutoBotToolName('gateway-example-3', GATEWAY)).toBe(true)
  expect(isAutoBotToolName('gateway-example-1', GATEWAY)).toBe(false)
  expect(isAutoBotToolName('gateway-example-prod', GATEWAY)).toBe(false)
  expect(isAutoBotToolName('linear', GATEWAY)).toBe(false)
})

it('turns untrusted server names into safe tool names, skipping ones that name nothing new', () => {
  const name = (info: { name: string; title?: string }) => botToolNameFromServerInfo(info, GATEWAY)
  expect(name({ name: '../../etc/passwd' })).toBe('etc-passwd')
  expect(name({ name: 'Café\u0000 Orders\n' })).toBe('cafe-orders')
  expect(name({ name: 'x'.repeat(300) })).toBe('x'.repeat(64))
  expect(name({ name: 'GitHub MCP Server' })).toBe('github')
  expect(name({ name: 'FastMCP' })).toBeNull()
  // A catalog app's id is never a server's to take: it would bring that app's page and logo.
  expect(name({ name: 'Sentry' })).toBe('sentry-gateway-example')
  // At the app's own host its name says nothing new, so the server's other name is tried.
  expect(
    botToolNameFromServerInfo(
      { title: 'Sentry', name: 'Project Issues' },
      'https://mcp.sentry.dev/mcp'
    )
  ).toBe('project-issues')
  expect(name({ name: '日本語' })).toBeNull()
  // A title that only names the gateway falls through to the server's own name.
  expect(name({ name: 'linear', title: 'Gateway Example' })).toBe('linear')
})
