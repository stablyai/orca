import { describe, expect, it } from 'vitest'
import { parseOpenCodeGenerationOutput } from './opencode-generation-output'

describe('parseOpenCodeGenerationOutput', () => {
  it('accepts NDJSON output with a leading UTF-8 BOM', () => {
    const stdout = '\uFEFF{"type":"text","part":{"id":"p1","text":"feat: add parser"}}\n'
    expect(parseOpenCodeGenerationOutput(stdout)).toEqual({
      ok: true,
      text: 'feat: add parser'
    })
  })

  it('falls back past empty or whitespace-only error fields', () => {
    expect(
      parseOpenCodeGenerationOutput(
        '{"type":"error","error":{"data":{"message":"   "},"message":"Rate limit exceeded","name":"ApiError"}}\n'
      )
    ).toEqual({
      ok: false,
      error: 'Rate limit exceeded'
    })

    expect(
      parseOpenCodeGenerationOutput(
        '{"type":"error","error":{"data":{"message":""},"message":"  ","name":"AuthError"}}\n'
      )
    ).toEqual({
      ok: false,
      error: 'AuthError'
    })

    expect(
      parseOpenCodeGenerationOutput(
        '{"type":"error","error":{"data":{"message":""},"message":"","name":"   "}}\n'
      )
    ).toEqual({
      ok: false,
      error: 'OpenCode reported an error.'
    })
  })

  it('does not collide anonymous or empty-id text parts with literal part ids', () => {
    const stdout = [
      '{"type":"text","part":{"text":"first"}}',
      '{"type":"text","part":{"id":"","text":"second"}}',
      '{"type":"text","part":{"id":"anonymous-0","text":"third"}}'
    ].join('\n')

    expect(parseOpenCodeGenerationOutput(stdout)).toEqual({
      ok: true,
      text: 'first\nsecond\nthird'
    })
  })
})
