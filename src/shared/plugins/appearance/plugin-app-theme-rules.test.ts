import { expect, it } from 'vitest'
import { toRuntimeExecutionHostId, toSshExecutionHostId } from '../../execution-host/execution-host'
import { pluginAppThemeRulesSchema } from './plugin-app-theme-rules'

it('preserves encoded execution hosts while rejecting malformed hosts and escaped subject IDs', () => {
  const rule = (hostId: string, id = 'chat-1') => ({
    context: { kind: 'chat', hostId, id },
    theme: 'dark-look'
  })
  const runtime = toRuntimeExecutionHostId('wsl:ubuntu')
  const ssh = toSshExecutionHostId('remote:dev')
  const configuration = { anchor: 'anchor', rules: [rule(runtime), rule(ssh)] }
  expect(
    pluginAppThemeRulesSchema.parse(configuration).rules.map((item) => item.context.hostId)
  ).toEqual(['runtime:wsl%3Aubuntu', 'ssh:remote%3Adev'])
  for (const rules of [
    [rule('runtime:wsl:ubuntu')],
    [rule('runtime:invalid%')],
    [rule('runtime:%C0%AF')],
    [rule(`runtime:${String.fromCharCode(0xd800)}`)],
    [rule('somewhere')],
    [rule('local', 'invalid%3Aid')],
    [rule(runtime), rule(runtime)]
  ]) {
    expect(pluginAppThemeRulesSchema.safeParse({ anchor: 'anchor', rules }).success).toBe(false)
  }
})
