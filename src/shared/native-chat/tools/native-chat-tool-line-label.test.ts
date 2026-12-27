import { describe, expect, it } from 'vitest'
import {
  nativeChatToolCategory,
  nativeChatToolIconName,
  nativeChatToolRunCategory
} from './native-chat-tool-icon'
import { nativeChatToolLineLabel } from './native-chat-tool-line-label'

describe('web_fetch tool classification and line labels', () => {
  it('classifies web_fetch with the webSearch category and globe icon', () => {
    expect(nativeChatToolCategory('web_fetch')).toBe('webSearch')
    expect(nativeChatToolCategory(' Web_Fetch ')).toBe('webSearch')
    expect(nativeChatToolIconName('web_fetch')).toBe('globe')
    expect(
      nativeChatToolRunCategory([
        { name: 'web_fetch', input: { url: 'https://example.com/a' } },
        { name: 'web_search', input: { query: 'orca' } }
      ])
    ).toBe('webSearch')
  })

  it('keeps MCP tools named web_fetch classified as mcpToolCall', () => {
    const mcp = { server: 'docs', tool: 'web_fetch' }
    expect(nativeChatToolCategory('mcp__docs__web_fetch')).toBe('mcpToolCall')
    expect(nativeChatToolCategory('web_fetch', mcp)).toBe('mcpToolCall')
  })

  it('formats web_fetch rows with fetch verbs and scheme-stripped URL targets', () => {
    const url = 'https://example.com/docs/getting-started'
    expect(
      nativeChatToolLineLabel({
        type: 'tool-call',
        name: 'web_fetch',
        input: { url },
        state: 'running'
      })
    ).toMatchObject({
      verb: 'fetching',
      target: 'example.com/docs/getting-started',
      title: url,
      command: false,
      filePath: null
    })

    expect(
      nativeChatToolLineLabel({
        type: 'tool-call',
        name: 'web_fetch',
        input: { url },
        state: 'completed'
      })
    ).toMatchObject({
      verb: 'fetched',
      target: 'example.com/docs/getting-started',
      title: url,
      command: false,
      filePath: null
    })

    expect(
      nativeChatToolLineLabel(
        {
          type: 'tool-call',
          name: 'web_fetch',
          input: { url },
          state: 'failed'
        },
        { type: 'tool-result', output: '404 Not Found', isError: true }
      )
    ).toMatchObject({
      verb: 'triedFetch',
      target: 'example.com/docs/getting-started',
      title: url,
      command: false,
      filePath: null
    })
  })

  it('preserves web_search verbs as web search rather than fetch', () => {
    expect(
      nativeChatToolLineLabel({
        type: 'tool-call',
        name: 'web_search',
        input: { query: 'orca release notes' },
        state: 'completed'
      })
    ).toMatchObject({
      verb: 'searchedWeb',
      target: 'orca release notes'
    })
  })
})
