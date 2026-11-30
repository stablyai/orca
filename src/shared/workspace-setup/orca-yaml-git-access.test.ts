import { expect, it } from 'vitest'
import { parseOrcaYaml } from './orca-yaml'

it('keeps declared Git access separate from recipes that use the default', () => {
  const hooks = parseOrcaYaml(`
environmentRecipes:
  - {id: legacy, name: Legacy, create: ./create}
  - {id: bundled, name: Bundled, create: ./create, gitAccess: none}
`)

  expect(hooks?.environmentRecipes).toEqual([
    { id: 'legacy', name: 'Legacy', create: './create' },
    { id: 'bundled', name: 'Bundled', create: './create', gitAccess: 'none' }
  ])
})

it('keeps a recipe and its environment allowlist when Git access is invalid', () => {
  const hooks = parseOrcaYaml(`
environmentRecipes:
  - id: restricted
    name: Restricted
    create: ./create
    destroy: ./destroy
    gitAccess: null
    passEnv: []
`)

  expect(hooks?.environmentRecipes).toEqual([
    { id: 'restricted', name: 'Restricted', create: './create', destroy: './destroy', passEnv: [] }
  ])
  expect(hooks?.environmentRecipeDiagnostics).toMatchObject([{ index: 0, field: 'gitAccess' }])
})
