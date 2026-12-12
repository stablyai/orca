import * as z from 'zod'
import { describe, expect, it } from 'vitest'
import {
  parseRpcParamsTolerantly,
  readCriticalParams,
  REFUSE_UNKNOWN_KEYS
} from './rpc-params-tolerant-parse'

const updates = z
  .object({
    id: z.string(),
    updates: z.object({ mirror: z.boolean().optional() }).strict(),
    items: z.array(z.object({ x: z.number() }).strict()).optional(),
    tidyUp: z.object({ on: z.boolean().optional() }).optional()
  })
  .strict()

describe('parseRpcParamsTolerantly', () => {
  it('drops keys a newer sender added at any depth and leaves the sent object alone', () => {
    const sent = {
      id: 'a',
      future: 1,
      updates: { mirror: true, newer: 'x' },
      items: [{ x: 1, 'a/b': 2 }]
    }
    expect(parseRpcParamsTolerantly(updates, sent)).toEqual({
      ok: true,
      value: { id: 'a', updates: { mirror: true }, items: [{ x: 1 }] }
    })
    expect(sent.updates).toEqual({ mirror: true, newer: 'x' })
  })

  it('still refuses invalid known fields and objects that refuse unknown keys', () => {
    expect(parseRpcParamsTolerantly(updates, { id: 1, future: 1, updates: {} }).ok).toBe(false)
    const ssh = z.strictObject({ host: z.string() }, REFUSE_UNKNOWN_KEYS)
    expect(parseRpcParamsTolerantly(ssh, { host: 'h', password: 'p' }).ok).toBe(false)
    expect(parseRpcParamsTolerantly(ssh, { host: 'h' }).ok).toBe(true)
  })

  it('refuses every critical key that does not survive parsing, however it was dropped', () => {
    const refused = (params: unknown, crit: string[], schema: z.ZodType | null = updates) =>
      parseRpcParamsTolerantly(schema, params, crit)
    expect(refused({ id: 'a', updates: { deadline: 5 } }, ['/updates/deadline'])).toEqual({
      ok: false,
      unsupportedCritical: ['/updates/deadline']
    })
    expect(
      refused({ id: 'a', updates: { newer: { dryRun: true } } }, ['/updates/newer/dryRun']).ok
    ).toBe(false)
    expect(
      refused({ id: 'a', updates: {}, tidyUp: { onlyIfIdle: true } }, ['/tidyUp/onlyIfIdle']).ok
    ).toBe(false)
    expect(refused({ dryRun: true }, ['/dryRun'], null).ok).toBe(false)
    expect(refused({ id: 'a', updates: {}, future: 1 }, ['/id', '/absent'])).toMatchObject({
      ok: true
    })
  })

  it('reads crit only as RFC 6901 JSON Pointers', () => {
    expect(readCriticalParams(undefined)).toEqual([])
    expect(readCriticalParams(['/a', '/a~1b', ''])).toEqual(['/a', '/a~1b', ''])
    for (const malformed of ['/a', ['deadline'], ['/a~2'], [1]]) {
      expect(readCriticalParams(malformed)).toBeNull()
    }
  })
})
