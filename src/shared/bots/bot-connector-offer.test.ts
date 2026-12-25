import { describe, expect, it } from 'vitest'
import {
  connectorOfferReply,
  connectorOfferText,
  connectorOfferWorkspace,
  isLinkedConnectorOfferConnected
} from './bot-connector-offer'

const connectedBot = {
  slack: { appId: 'A_ACME', teamId: 'T_ACME' },
  slackApps: [{ appId: 'A_ACME', teamId: 'T_ACME' }],
  linear: { workspaceId: 'L_ACME', workspaceName: 'Acme Inc', urlKey: 'acme' },
  linearWorkspaces: [{ workspaceId: 'L_ACME', workspaceName: 'Acme Inc', urlKey: 'acme' }],
  github: {}
}

describe('connectorOfferWorkspace and isLinkedConnectorOfferConnected', () => {
  it('keeps workspace scoping only for github', () => {
    expect(connectorOfferWorkspace('slack', 'acmegroup')).toBeUndefined()
    expect(connectorOfferWorkspace('linear', 'acme')).toBeUndefined()
    expect(connectorOfferWorkspace('google', 'acme')).toBeUndefined()
    expect(connectorOfferWorkspace('github', 'acme-org')).toBe('acme-org')
  })

  it('resolves persisted Slack and Linear cards with legacy workspace names once connected', () => {
    expect(
      isLinkedConnectorOfferConnected(connectedBot, { source: 'slack', workspace: 'acmegroup' }, [
        'Acme'
      ])
    ).toBe(true)
    expect(
      isLinkedConnectorOfferConnected(connectedBot, { source: 'slack', workspace: 'acmegroup' })
    ).toBe(true)
    expect(
      isLinkedConnectorOfferConnected(connectedBot, { source: 'linear', workspace: 'acme' }, [
        'Acme Inc'
      ])
    ).toBe(true)
    expect(
      isLinkedConnectorOfferConnected(connectedBot, { source: 'linear', workspace: 'acme' })
    ).toBe(true)
  })

  it('keeps GitHub cards scoped by org login', () => {
    expect(
      isLinkedConnectorOfferConnected(connectedBot, { source: 'github', workspace: 'other-org' }, [
        'acme-org'
      ])
    ).toBe(false)
    expect(
      isLinkedConnectorOfferConnected(connectedBot, { source: 'github', workspace: 'other-org' })
    ).toBe(false)
    expect(
      isLinkedConnectorOfferConnected(connectedBot, { source: 'github', workspace: 'other-org' }, [
        'acme-org',
        'other-org'
      ])
    ).toBe(true)
  })

  it('returns an unscoped add-access reply for connected Slack and Linear and omits legacy names in fallback text', () => {
    const slackReply = connectorOfferReply(connectedBot, 'slack', 'acmegroup')
    expect(slackReply.offered).toBe(true)
    expect(slackReply.addAccess).toBe(true)
    expect(slackReply.message).not.toContain('acmegroup')

    const linearReply = connectorOfferReply(connectedBot, 'linear', 'acme')
    expect(linearReply.offered).toBe(true)
    expect(linearReply.addAccess).toBe(true)
    expect(linearReply.message).not.toContain('acme')

    const githubReply = connectorOfferReply(connectedBot, 'github', 'other-org')
    expect(githubReply.offered).toBe(true)
    expect(githubReply.addAccess).toBe(true)
    expect(githubReply.message).toContain('(other-org)')

    expect(
      connectorOfferText({ botId: 'a1', source: 'slack', workspace: 'acmegroup' }, 'Scout')
    ).not.toContain('acmegroup')
    expect(
      connectorOfferText({ botId: 'a1', source: 'github', workspace: 'other-org' }, 'Scout')
    ).toContain('GitHub (other-org)')
  })
})
