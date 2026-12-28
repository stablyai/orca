import { describe, expect, it } from 'vitest'
import { readRuntimeRpcErrorCode } from './runtime-rpc-error-code'

const KNOWN = ['invalid_argument', 'selector_not_found', 'runtime_error']

describe('readRuntimeRpcErrorCode', () => {
  it('never returns a code outside the known list, which a host could fill with any text', () => {
    expect(readRuntimeRpcErrorCode({ code: 'session_token_abc123' }, KNOWN)).toBe('other_code')
    expect(readRuntimeRpcErrorCode(new Error('plain failure'), KNOWN)).toBeNull()
  })
})
