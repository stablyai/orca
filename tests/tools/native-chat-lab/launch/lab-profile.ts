import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { getE2ECompletedOnboardingProfile } from '../../../e2e/desktop/electron-fixtures/e2e-completed-onboarding-profile'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { LabLaunch } from './lab-config'

/** An onboarded profile whose agents are the simulators and whose side panels start closed. */
export function writeLabProfile({ userDataPath, commands, theme }: LabLaunch): void {
  const profile = getE2ECompletedOnboardingProfile()
  mkdirSync(userDataPath, { recursive: true })
  writeFileSync(
    path.join(userDataPath, 'orca-data.json'),
    `${JSON.stringify(
      {
        ...profile,
        settings: {
          ...profile.settings,
          telemetry: { ...profile.settings.telemetry, optedIn: false },
          sidebarSectionsIntro: 'dismissed',
          floatingTerminalEnabled: false,
          rightSidebarOpenByDefault: false,
          theme,
          // Orca shows the computer's own name otherwise, which would end up in screenshots.
          hostSettingOverrides: { [LOCAL_EXECUTION_HOST_ID]: { displayLabel: 'Lab computer' } },
          agentDefaultSurface: 'chat',
          nativeChatProviders: Object.fromEntries(Object.keys(commands).map((id) => [id, true])),
          agentCmdOverrides: Object.fromEntries(
            Object.entries(commands).map(([id, file]) => [id, `"${file}"`])
          )
        },
        ui: {
          ...profile.ui,
          sidebarOpen: false,
          rightSidebarOpen: false,
          statusBarVisible: false,
          starNagCompleted: true,
          appRailIntroSeen: true
        }
      },
      null,
      2
    )}\n`
  )
}
