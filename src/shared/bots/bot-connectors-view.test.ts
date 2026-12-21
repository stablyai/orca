import { describe, expect, it } from 'vitest'
import type { GoogleDefaultRead } from '../google/google-bot-accounts'
import type { GoogleAccountView } from '../google/google-connect-types'
import {
  botConnectorServices,
  formatBotConnectors,
  type BotConnectorWorkspace
} from './bot-connectors-view'
import { withChosenGitHubPlaces } from './bot-connectors-github-repos'
import { makeTestBot } from './bot.test-fixture'

const account = (email: string): GoogleAccountView => ({
  email,
  status: 'connected',
  services: [{ service: 'gmail', state: 'ready' }],
  connectedAt: 0
})

function googleRow(
  googleAccounts?: string[],
  hostEmails = ['Me@Work.com', 'me@gmail.com'],
  googleDefault: GoogleDefaultRead = { email: 'me@work.com' }
) {
  const services = botConnectorServices(
    { slack: null, linear: null, github: null, google: true, googleAccounts },
    {
      gh: 'signed-in',
      linear: false,
      google: hostEmails.map(account),
      googleApp: true,
      googleDefault
    }
  )
  return services.find((service) => service.source === 'google')
}
const googleDetail = (googleAccounts?: string[]) => googleRow(googleAccounts)?.detail

describe('orca bot connectors, Google', () => {
  it('lists only the accounts the bot may use, with its own default', () => {
    expect(googleDetail(['me@gmail.com'])).toBe('me@gmail.com (default): Gmail ready')
    // The host's email case doesn't hide which is the default.
    expect(googleDetail()).toBe('Me@Work.com (default): Gmail ready; me@gmail.com: Gmail ready')
  })

  it('says none of its accounts is here, not that nobody is signed in', () => {
    expect(googleRow(['gone@x.com'])?.gap).toContain(
      'None of the Google accounts on this computer is chosen for you'
    )
  })

  it('marks no default when the computer’s is unreadable and several are chosen', () => {
    const detail = googleRow(['me@work.com', 'me@gmail.com'], undefined, {
      unreadable: 'Keychain denied.'
    })?.detail
    expect(detail).toBe('Me@Work.com: Gmail ready; me@gmail.com: Gmail ready')
  })
})

describe('orca bot connectors, merged cloud and local chat apps', () => {
  it('lists connected cloud and local chat apps with commands, verbs, restrictions, and partial listings when cloud is offline', () => {
    const services = botConnectorServices(
      {
        slack: { appId: 'A1', teamId: 'T1' },
        slackApps: [{ appId: 'A1', teamId: 'T1' }],
        discordServers: [{ guildId: '123456789012345678', guildName: 'Studio' }],
        linear: null,
        github: null,
        google: false
      },
      {
        gh: 'signed-in',
        linear: false,
        cloudFailure: 'Orca Cloud offline.',
        localChat: [
          {
            source: 'lark',
            tool: 'orca lark',
            actsAs: 'bot',
            available: true,
            verbs: ['find', 'post', 'attach'],
            restrictions: ['group read needs permission']
          },
          {
            source: 'imessage',
            tool: 'orca bot post --to owner',
            actsAs: 'owner',
            available: true,
            restrictions: ['paired owner DM only']
          }
        ]
      },
      undefined
    )
    const text = formatBotConnectors({
      bot: 'Scout',
      services,
      workspaces: [
        { source: 'slack', ref: 'slack:T1:workspace', label: 'Acme Slack' },
        { source: 'lark', ref: 'lark:cli_1:workspace', label: 'Acme' }
      ],
      workspacesNote: 'Orca Cloud offline.'
    })

    expect(text).toContain('Feishu / Lark: `orca lark`, as Scout. Connected.')
    expect(text).toContain('Actions: find, post, attach · group read needs permission')
    expect(text).toContain('iMessage: `orca bot post --to owner`, as your owner. Signed in.')
    expect(text).toContain(
      'Discord: `orca bot reply`, as Scout. Couldn’t check connection. Orca Cloud offline.'
    )
    expect(text).toContain(
      'Where Scout is (refs for automations):\nslack:T1:workspace  slack: Acme Slack'
    )
    expect(text).toContain(
      'Other chat places (not for automations):\nlark:cli_1:workspace  lark: Acme'
    )
    expect(text).toContain('Orca Cloud offline.')
    expect(text).not.toContain('--offer lark')
    expect(text).not.toContain('--offer discord')
  })
})

describe('orca bot connectors, chosen GitHub repositories', () => {
  const workspaces: BotConnectorWorkspace[] = [
    {
      source: 'github',
      ref: 'github:42:workspace',
      label: 'acme',
      places: [
        { ref: 'github:42:777', label: 'acme/web' },
        { ref: 'github:42:888', label: 'acme/api' }
      ]
    },
    { source: 'lark', ref: 'lark:cli_1:workspace', label: 'Acme' }
  ]

  it('lists only the places of the repositories a limited bot listens to, and no chat app is narrowed', () => {
    const bot = makeTestBot({ github: { repos: [{ fullName: 'acme/web' }] } })
    const narrowed = withChosenGitHubPlaces(bot, workspaces)
    expect(narrowed[0].places).toEqual([{ ref: 'github:42:777', label: 'acme/web' }])
    expect(narrowed[1]).toEqual(workspaces[1])
    expect(withChosenGitHubPlaces(makeTestBot({ github: {} }), workspaces)).toEqual(workspaces)

    const text = formatBotConnectors({
      bot: 'Scout',
      services: botConnectorServices(bot, { gh: 'signed-in', linear: false }),
      workspaces: narrowed
    })
    expect(text).toContain('Only these repositories: acme/web.')
    expect(text).toContain(
      'Where Scout is (refs for automations):\ngithub:42:workspace  github: acme'
    )
    expect(text).toContain('  github:42:777  acme/web')
    expect(text).not.toContain('acme/api')
    expect(text).toContain('Other chat places (not for automations):\nlark:cli_1:workspace')
  })
})
