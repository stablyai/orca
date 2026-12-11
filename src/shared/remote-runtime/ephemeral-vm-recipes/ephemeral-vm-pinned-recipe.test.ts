import { expect, it } from 'vitest'
import { parseOrcaYaml } from '../../workspace-setup/orca-yaml'
import { buildRecipeInheritedEnv } from './ephemeral-vm-recipe-env'
import { runEphemeralVmRecipeStart } from './ephemeral-vm-recipe-runner'

it('keeps the lifecycle allowlist but refuses to start without valid pin instructions', async () => {
  const hooks = parseOrcaYaml(`environmentRecipes:
  - id: fixture
    name: Fixture
    create: exit 99
    suspend: exit 0
    resume: exit 0
    pinSourceRef: "true"
    passEnv: []
`)
  const recipe = hooks?.environmentRecipes?.[0]
  if (!recipe) {
    throw new Error('The lifecycle recipe must still be available')
  }
  expect(
    buildRecipeInheritedEnv({ HOME: '/fixture', FIXTURE_ONLY: 'value' }, recipe.passEnv)
  ).toEqual({
    HOME: '/fixture'
  })
  expect(await runEphemeralVmRecipeStart({ recipe, repoPath: process.cwd() })).toMatchObject({
    ok: false,
    errorCode: 'pinnedSourceInvalid',
    exitCode: null
  })
  expect(
    await runEphemeralVmRecipeStart({
      recipe: { ...recipe, pinSourceRef: true },
      repoPath: process.cwd()
    })
  ).toMatchObject({ ok: false, errorCode: 'pinnedSourceContextRequired', exitCode: null })
})
