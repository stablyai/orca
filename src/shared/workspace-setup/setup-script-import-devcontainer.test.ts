import { expect, it } from 'vitest'
import { inspectDevcontainerConfig } from './setup-script-import-devcontainer'

it('reports the variables a setup command may rely on as skipped', async () => {
  const config = `{
    "containerEnv": { "DB_NAME": "app_test" },
    "remoteEnv": { "PGHOST": "localhost" },
    "postCreateCommand": "createdb \\"$DB_NAME\\""
  }`
  const candidate = await inspectDevcontainerConfig(async () => config)

  expect(candidate?.setup).toBe('createdb "$DB_NAME"')
  expect(candidate?.unsupportedFields).toEqual(['containerEnv', 'remoteEnv'])
})
