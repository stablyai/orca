import { expect, it } from 'vitest'
import { parsePluginVmRecipeArtifact } from './plugin-vm-recipe-artifact'

it('passes a plugin recipe Git access declaration to the workspace recipe', () => {
  const recipe = parsePluginVmRecipeArtifact(
    JSON.stringify({
      schemaVersion: 1,
      id: 'container',
      name: 'Container',
      create: './container create',
      gitAccess: 'none'
    })
  )

  expect(recipe).toEqual({
    id: 'container',
    name: 'Container',
    create: './container create',
    gitAccess: 'none'
  })
})
