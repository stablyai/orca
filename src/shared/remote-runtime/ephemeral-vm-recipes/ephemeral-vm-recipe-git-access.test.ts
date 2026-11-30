import { expect, it } from 'vitest'
import { parseEphemeralVmRecipeResult } from './ephemeral-vm-recipes'

it('reads a create result override without changing the stored connection result', () => {
  const connection = {
    type: 'ssh',
    target: { label: 'VM', host: 'vm.example', port: 22, username: 'orca' },
    projectRoot: '/workspace'
  }
  const result = { schemaVersion: 2, checkoutMode: 'provisioned-root', connection }

  expect(parseEphemeralVmRecipeResult(JSON.stringify({ ...result, gitAccess: 'read' }))).toEqual({
    ok: true,
    result,
    gitAccess: 'read'
  })
  expect(
    parseEphemeralVmRecipeResult(JSON.stringify({ ...result, gitAccess: 'download' }))
  ).toMatchObject({ ok: false })
})
