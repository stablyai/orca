import { expect, it } from 'vitest'
import { botMcpAppForTool, botToolMatchesApp, BOT_MCP_APPS } from '../bots/connectors/bot-mcp-apps'
import {
  catalogEntryForServer,
  catalogInstallName,
  serverMatchesEndpoint,
  catalogServerTitle,
  MCP_SERVER_CATALOG
} from './mcp-server-catalog'

// A name collision must never send Manage or sign-in to an unrelated server.
it('keeps a custom atomicmail server separate when the preset gets a free name', () => {
  const app = MCP_SERVER_CATALOG.find((entry) => entry.id === 'atomicmail')!
  const custom = { name: app.id, transport: 'http' as const, detail: 'https://other.example/mcp' }
  for (const detail of [
    custom.detail,
    `${app.url}-other`,
    `${app.url}?tenant=other`,
    app.url.replace('https:', 'http:')
  ]) {
    expect(catalogEntryForServer({ ...custom, detail })).toBeUndefined()
    expect(botMcpAppForTool({ ...custom, detail, remote: true })).toBeUndefined()
  }
  expect(
    catalogEntryForServer({ ...custom, transport: 'command', detail: app.url })
  ).toBeUndefined()
  expect(
    botMcpAppForTool({ name: app.id, remote: false, detail: 'node server.js' })
  ).toBeUndefined()
  const name = catalogInstallName(app, [custom, { name: 'atomicmail-2' }])
  expect(name).toBe('atomicmail-3')
  for (const detail of [app.url, `${app.url}/`]) {
    expect(catalogEntryForServer({ name, detail, transport: 'http' })).toBe(app)
    // The CLI signs in remote tools. Orca-managed OAuth tools keep the URL but are not remote.
    for (const remote of [true, false]) {
      expect(botMcpAppForTool({ name, detail, remote })?.id).toBe(app.id)
    }
  }
})

it('distinguishes saved accounts at the same endpoint in removal prompts', () => {
  const app = MCP_SERVER_CATALOG.find((entry) => entry.id === 'atomicmail')!
  const title = (name: string) =>
    catalogServerTitle(name, catalogEntryForServer({ name, detail: app.url, transport: 'http' }))
  expect(title('atomicmail')).toBe('Atomic Mail')
  expect(title('support')).toBe('Atomic Mail (support)')
  expect(title('ops')).toBe('Atomic Mail (ops)')
})

it('keeps the existing Manage route when a named bot app uses the Atomic Mail URL', () => {
  const app = MCP_SERVER_CATALOG.find((entry) => entry.id === 'atomicmail')!
  const tool = { name: 'notion', detail: app.url, remote: true }
  expect(botMcpAppForTool(tool)?.id).toBe('notion')
  expect(
    BOT_MCP_APPS.filter((entry) => botToolMatchesApp(entry, tool)).map((entry) => entry.id)
  ).toEqual(['notion', 'atomicmail'])
  const server = { ...tool, transport: 'http' as const }
  expect(catalogEntryForServer(server)?.id).toBe('notion')
  expect(serverMatchesEndpoint(app, server)).toBe(true)
  expect(serverMatchesEndpoint(app, { ...server, transport: 'command' })).toBe(false)
})
