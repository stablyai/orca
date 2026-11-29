import { describe, expect, it } from 'vitest'
import { applicationHomeChildPathIn, applicationHomePath } from './application-home'
import {
  APPLICATION_HOME_DIRECTORY_NAME,
  CLI_COMMAND_NAME,
  CLI_DEV_COMMAND_NAME,
  DAEMON_COMMAND_NAME,
  DAEMON_JOB_LABEL_PREFIX,
  isDevProfileUserDataPath,
  PRODUCT_APPLICATION_ID,
  SERVE_LAUNCHD_LABEL,
  SERVE_SYSTEMD_UNIT_NAME,
  URL_SCHEME,
  WINDOWS_CLI_COMMAND_NAME
} from './product-identity'

describe('product runtime identity', () => {
  it('names only Kairo commands, so resolving one can never select a Kairo executable', () => {
    expect(CLI_COMMAND_NAME).toBe('kairo')
    expect(CLI_DEV_COMMAND_NAME).toBe('kairo-dev')
    expect(DAEMON_COMMAND_NAME).toBe('kairod')
    expect(WINDOWS_CLI_COMMAND_NAME).toBe('kairo.cmd')
    expect([CLI_COMMAND_NAME, CLI_DEV_COMMAND_NAME, DAEMON_COMMAND_NAME]).not.toContain('orca')
  })

  it('owns a home separate from Kairo', () => {
    expect(APPLICATION_HOME_DIRECTORY_NAME).toBe('.kairo')
    expect(applicationHomePath('/home/ada')).toBe('/home/ada/.kairo')
    expect(applicationHomeChildPathIn('/home/ada', 'agent-hooks', 'codex-hook.sh')).toBe(
      '/home/ada/.kairo/agent-hooks/codex-hook.sh'
    )
    expect(applicationHomePath('/home/ada')).not.toContain('.orca')
  })

  it('owns a Kairo service namespace instead of sharing Kairo labels', () => {
    expect(PRODUCT_APPLICATION_ID).toBe('io.saelix.kairo')
    expect(SERVE_LAUNCHD_LABEL).toBe('io.saelix.kairo.serve')
    expect(SERVE_SYSTEMD_UNIT_NAME).toBe('kairo-serve.service')
    expect(DAEMON_JOB_LABEL_PREFIX).toBe('io.saelix.kairo.terminal')
    expect(SERVE_LAUNCHD_LABEL).not.toContain('stablyai')
  })

  it('accepts only the kairo URL scheme and never claims orca', () => {
    expect(URL_SCHEME).toBe('kairo')
  })

  it('recognizes the established dev profile layouts', () => {
    expect(isDevProfileUserDataPath('/profiles/kairo-dev/userData')).toBe(true)
    expect(isDevProfileUserDataPath('/profiles/kairo-dev-wt/branch')).toBe(true)
    expect(isDevProfileUserDataPath('/profiles/Kairo/userData')).toBe(false)
    expect(isDevProfileUserDataPath('/profiles/orca-dev/userData')).toBe(false)
  })
})
