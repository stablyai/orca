import { describe, expect, it } from 'vitest'
import {
  codemodeContentText,
  codemodeMetadataFromResult,
  codemodeScriptText,
  stripCodemodeResultHeader
} from './native-chat-codemode'

describe('codemode result normalization', () => {
  it('strips only Pi script headers and preserves the output after them', () => {
    expect(
      stripCodemodeResultHeader(
        'Script completed\nWall time 1.2 seconds\nOutput:\n==> text 1/1 <==\nhello'
      )
    ).toBe('==> text 1/1 <==\nhello')
    expect(
      stripCodemodeResultHeader(
        'Script failed\nWall time 0.0 seconds\nOutput:\nScript error:\nboom'
      )
    ).toBe('Script error:\nboom')
    expect(stripCodemodeResultHeader('Script completed\nnot a header')).toBe(
      'Script completed\nnot a header'
    )
  })

  it('joins adjacent text blocks without adding a blank line after a newline-ending block', () => {
    expect(
      codemodeContentText([
        { type: 'text', text: 'header\n' },
        { type: 'text', text: 'body' },
        { type: 'text', text: 'next' }
      ])
    ).toEqual({ text: 'header\nbody\nnext', present: true })
    expect(codemodeContentText([])).toEqual({ text: '', present: false })
  })

  it('merges live nested previews with full nested event arguments by id', () => {
    const metadata = codemodeMetadataFromResult({
      details: {
        calls: [
          { id: 'cm/1', name: 'read', args: '{"path":"/a"}', status: 'ok', durationMs: 4 },
          { id: 'cm/2', name: 'write', args: '{"path":"/b"}', status: 'error', error: 'EACCES' }
        ],
        fullOutputPath: '/tmp/out.txt'
      },
      durationMs: 42,
      argsById: new Map([['cm/1', { path: '/a', offset: 1 }]])
    })
    expect(metadata).toEqual({
      calls: [
        {
          id: 'cm/1',
          name: 'read',
          args: { path: '/a', offset: 1 },
          status: 'ok',
          durationMs: 4
        },
        {
          id: 'cm/2',
          name: 'write',
          args: '{"path":"/b"}',
          status: 'error',
          error: 'EACCES'
        }
      ],
      fullOutputPath: '/tmp/out.txt',
      durationMs: 42
    })
  })

  it('reads a script from full args, JSON text, or a bounded partial head', () => {
    expect(codemodeScriptText({ code: 'return 1' })).toEqual({
      code: 'return 1',
      truncated: false
    })
    expect(codemodeScriptText('{"code":"return 2"}')).toEqual({
      code: 'return 2',
      truncated: false
    })
    expect(
      codemodeScriptText({
        truncated: true,
        head: '{"code":"const a = 1;\\nconst b'
      })
    ).toEqual({ code: 'const a = 1;\nconst b', truncated: true })
  })
})
