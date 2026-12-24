import { describe, expect, it } from 'vitest'
import { botToolAppsOf } from './bot-connector-entries'

const appOfToolNamedNotion = (detail: string) =>
  botToolAppsOf([{ name: 'notion', detail, remote: true }], {})[0]?.app?.id

// A tool shown as a vendor's app is trusted as that vendor's, so its saved address must be theirs.
describe('botToolAppsOf', () => {
  it.each([
    ['https://mcp.notion.com/mcp', 'notion'],
    ['https://mcp.notion.com/mcp/', 'notion'],
    ['https://mcp.supabase.com/mcp?project_ref=abc', 'supabase'],
    // An older path on the vendor's own host.
    ['https://mcp.atlassian.com/v1/sse', 'atlassian'],
    ['https://mcp.eu.intercom.com/mcp', 'intercom'],
    ['https://mcp.us5.datadoghq.com/v1/mcp', 'datadog'],
    ['https://gitlab.example.com:8443/api/v4/mcp/', 'gitlab']
  ])('knows the app saved at %s, whatever its name', (url, id) => {
    expect(appOfToolNamedNotion(url)).toBe(id)
  })

  it.each([
    'https://notion.example.com/mcp',
    'https://mcp.notion.com.example.com/mcp',
    'https://mcp.notion.com@example.com/mcp',
    'http://mcp.notion.com/mcp'
  ])('takes a tool named notion at %s for no app', (url) => {
    expect(appOfToolNamedNotion(url)).toBeUndefined()
  })
})
