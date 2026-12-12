import { describe, expect, it } from 'vitest'
import { resolveBrowserAnnotateStartTool } from './browser-annotate-start-tool'

describe('resolveBrowserAnnotateStartTool', () => {
  it('falls back to Grab for a malformed persisted choice', () => {
    expect(resolveBrowserAnnotateStartTool({ browserAnnotateButtonStartTool: 'pen' })).toBe('copy')
  })

  it('starts the remembered tool for last-used', () => {
    expect(
      resolveBrowserAnnotateStartTool({
        browserAnnotateButtonStartTool: 'last-used',
        browserAnnotateLastUsedTool: 'draw'
      })
    ).toBe('draw')
  })

  it('falls back to Grab for last-used before any tool was picked', () => {
    expect(resolveBrowserAnnotateStartTool({ browserAnnotateButtonStartTool: 'last-used' })).toBe(
      'copy'
    )
  })
})
