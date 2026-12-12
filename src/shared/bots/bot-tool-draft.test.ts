import { describe, expect, it } from 'vitest'
import { botToolDraftInput, draftFromServer } from './bot-tool-draft'

const httpTool = (header: string) =>
  draftFromServer({
    name: 'acme',
    url: 'https://mcp.acme.example/mcp',
    transport: 'http',
    headers: [{ key: header, configured: true }]
  })

const commandTool = (name: string) =>
  draftFromServer({
    name: 'acme',
    command: 'npx',
    args: [],
    env: [{ key: name, configured: true }]
  })

describe('botToolDraftInput', () => {
  // A header's name is case-insensitive, so only changing its case must not demand a new value.
  it('keeps a saved header value when only the name case changes', () => {
    const draft = httpTool('Authorization')
    draft.headers[0]!.key = 'authorization'

    expect(botToolDraftInput(draft)).toMatchObject({
      headers: [{ key: 'authorization', keep: true }]
    })
  })

  it('keeps a saved environment value only under its exact name', () => {
    const draft = commandTool('API_TOKEN')
    draft.env[0]!.key = 'api_token'
    expect(botToolDraftInput(draft)).toMatchObject({ env: [{ key: 'api_token', value: '' }] })

    draft.env[0]!.key = 'API_TOKEN'
    expect(botToolDraftInput(draft)).toMatchObject({ env: [{ key: 'API_TOKEN', keep: true }] })
  })
})
