import { describe, expect, it } from 'vitest'
import { GROK_SESSION_OPTION_CATALOG } from './agent-session-option-catalog-grok'
import { GROK_ACP_DIALECT } from '../../../../main/acp/acp-dialects/grok-dialect'
import { AcpAgentError } from '../../../../main/acp/transport/acp-errors'

describe('Grok effort catalog', () => {
  it('does not offer unsupported Low effort for Grok 4.7', () => {
    const effort = GROK_SESSION_OPTION_CATALOG.models[0]?.options[0]
    expect(effort?.kind.type).toBe('select')
    if (effort?.kind.type !== 'select') {
      return
    }
    expect(effort.kind.choices.map((choice) => choice.value)).toEqual(['medium', 'high', 'xhigh'])
  })

  it('does not call an invalid effort a usage limit', () => {
    const failure = GROK_ACP_DIALECT.promptFailure?.(
      new AcpAgentError(-32003, 'invalid reasoning effort: low', {
        message: 'invalid reasoning effort: low'
      }),
      Date.now()
    )
    expect(failure).toEqual({ stopReason: 'error', providerFailure: true })
  })
})
