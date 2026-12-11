// Example payloads for the team's bot settings wire. See cloud-bots-wire-fixtures.ts.
import { T0, USER_A, req } from './cloud-bots-wire-fixture-samples'

export const CLOUD_BOTS_ORG_SETTINGS_WIRE_FIXTURES: Readonly<Record<string, readonly unknown[]>> = {
  PutOrgSettingsRequest: [req({ blockBotMerges: true })],
  GetOrgSettingsResponse: [
    { settings: { blockBotMerges: false, setByUserId: null, setAt: null } },
    {
      settings: {
        blockBotMerges: false,
        setByUserId: null,
        setAt: null,
        availableHarnesses: ['claude', 'codex']
      }
    }
  ],
  PutOrgSettingsResponse: [{ settings: { blockBotMerges: true, setByUserId: USER_A, setAt: T0 } }]
}
