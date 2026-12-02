// Example payloads for the Slack setup wire. See cloud-bots-wire-fixtures.ts.
import { T0, req } from './cloud-bots-wire-fixture-samples'

export const CLOUD_BOTS_SLACK_WIRE_FIXTURES: Readonly<Record<string, readonly unknown[]>> = {
  ListSlackChannelsQuery: [{ teamId: 'T0123' }, { teamId: 'T0123', cursor: 'dGVhbTpD', limit: 50 }],
  ListSlackChannelsResponse: [
    {
      channels: [
        { id: 'C0123', name: 'eng', isPrivate: false, isShared: false },
        { id: 'C0456', name: 'partner-x', isPrivate: true, isShared: true }
      ],
      nextCursor: 'dGVhbTpD'
    },
    { channels: [], nextCursor: null }
  ],
  ListSlackAppsResponse: [
    {
      apps: [
        { teamId: 'T0123', teamName: 'Acme', appId: 'A0123', installed: true, expiresAt: null },
        { teamId: 'T0456', teamName: null, appId: null, installed: false, expiresAt: T0 + 600_000 }
      ]
    },
    { apps: [] }
  ],
  // A fake, shaped like Slack's: never a real token.
  CreateSlackGrantRequest: [req({ refreshToken: 'xoxe-1-fake-refresh-token' })],
  CreateSlackGrantResponse: [{ teamId: 'T0123' }]
}
