import { describe, expect, it } from 'vitest'
import { parseAntigravityGenerationOutput } from './antigravity-generation-stream'

describe('parseAntigravityGenerationOutput', () => {
  it('surfaces ERROR result payloads even when response is omitted or non-string', () => {
    expect(
      parseAntigravityGenerationOutput(
        JSON.stringify({
          event: 'result',
          result: { status: 'ERROR', error: 'Unknown model: foo' }
        })
      )
    ).toEqual({ ok: false, error: 'Unknown model: foo' })

    expect(
      parseAntigravityGenerationOutput(
        JSON.stringify({
          event: 'result',
          result: { status: 'ERROR', response: null, error: { message: 'Quota exceeded' } }
        })
      )
    ).toEqual({ ok: false, error: 'Quota exceeded' })

    expect(
      parseAntigravityGenerationOutput(
        JSON.stringify({
          event: 'result',
          result: { status: 'ERROR' }
        })
      )
    ).toEqual({ ok: false, error: 'Antigravity reported an error.' })
  })

  it('tolerates benign non-JSON and non-event stdout lines around single-line and multi-line JSON', () => {
    const ndjson = [
      'Warning: sandbox unavailable',
      '[warn] malformed {config',
      '{"level":"info","msg":"starting"}',
      JSON.stringify({ event: 'init', conversation_id: 'abc' }),
      'loading model...',
      JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', response: 'feat: parse output' }
      }),
      'Done.'
    ].join('\n')
    expect(parseAntigravityGenerationOutput(ndjson)).toEqual({
      ok: true,
      text: 'feat: parse output'
    })

    const multiline = [
      'Warning: update available',
      '{ "unterminated quote',
      '{',
      '  "event": "result",',
      '  "result": {',
      '    "status": "SUCCESS",',
      '    "response": "fix: handle {braces} and \\"quotes\\""',
      '  }',
      '}',
      'telemetry flushed'
    ].join('\n')
    expect(parseAntigravityGenerationOutput(multiline)).toEqual({
      ok: true,
      text: 'fix: handle {braces} and "quotes"'
    })
  })

  it('still rejects malformed SUCCESS results and streams with no valid Antigravity events', () => {
    expect(
      parseAntigravityGenerationOutput(
        JSON.stringify({ event: 'result', result: { status: 'SUCCESS' } })
      )
    ).toMatchObject({ ok: false, errorCode: 'antigravityInvalidResult' })

    expect(parseAntigravityGenerationOutput('plain text only')).toMatchObject({
      ok: false,
      errorCode: 'antigravityInvalidEvents'
    })

    expect(
      parseAntigravityGenerationOutput(JSON.stringify({ event: 'init', conversation_id: 'abc' }))
    ).toMatchObject({ ok: false, errorCode: 'antigravityNoFinalResult' })
  })

  it('surfaces top-level error events when no final result arrives or ahead of partial response text', () => {
    expect(
      parseAntigravityGenerationOutput(
        JSON.stringify({ event: 'error', message: 'Authentication required' })
      )
    ).toEqual({ ok: false, error: 'Authentication required' })

    expect(
      parseAntigravityGenerationOutput(
        [
          JSON.stringify({ event: 'error', message: 'Rate limit exceeded' }),
          JSON.stringify({
            event: 'result',
            result: { status: 'ERROR', response: 'partial draft text' }
          })
        ].join('\n')
      )
    ).toEqual({ ok: false, error: 'Rate limit exceeded' })
  })

  it('bounds deeply nested error objects without overflowing the call stack', () => {
    const depth = 20_000
    const deepError = `{"event":"result","result":{"status":"ERROR","error":${'{"error":'.repeat(depth)}"boom"${'}'.repeat(depth)}}}`
    expect(parseAntigravityGenerationOutput(deepError)).toEqual({
      ok: false,
      error: 'Antigravity reported an error.'
    })

    expect(
      parseAntigravityGenerationOutput(
        JSON.stringify({
          event: 'result',
          result: {
            status: 'ERROR',
            error: { message: '   ', error: { detail: 'Nested detail' } }
          }
        })
      )
    ).toEqual({ ok: false, error: 'Nested detail' })
  })

  it('recovers trailing multiline JSON after unclosed and broken brace prefixes', () => {
    const unclosedPrefix = Array.from({ length: 120 }, () => '{ unclosed noise')
    const brokenNested = [
      ...Array.from({ length: 16 }, () => '{'),
      '{"broken":',
      ...Array.from({ length: 17 }, () => '}')
    ]
    const trailingMultiline = [
      '{',
      '  "event": "result",',
      '  "result": {',
      '    "status": "SUCCESS",',
      '    "response": "recovered multiline"',
      '  }',
      '}'
    ]
    expect(
      parseAntigravityGenerationOutput(
        [...unclosedPrefix, ...brokenNested, ...trailingMultiline].join('\n')
      )
    ).toEqual({
      ok: true,
      text: 'recovered multiline'
    })

    const siblingUnderSharedRoot = [
      '{"a":',
      '{"b":',
      '{"c":',
      'x'.repeat(10_000),
      '{"d":',
      '!'.repeat(100),
      '}',
      '}',
      '}',
      '{',
      '"event":"result",',
      '"result":{"status":"SUCCESS","response":"ok"}',
      '}',
      '}'
    ].join('\n')
    expect(parseAntigravityGenerationOutput(siblingUnderSharedRoot)).toEqual({
      ok: true,
      text: 'ok'
    })
  })
})
