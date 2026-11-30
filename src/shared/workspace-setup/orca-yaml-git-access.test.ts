import { expect, it } from 'vitest'
import { parseOrcaYaml } from './orca-yaml'

it('keeps declared Git access separate from recipes that use the default', () => {
  const hooks = parseOrcaYaml(`
environmentRecipes:
  - {id: legacy, name: Legacy, create: ./create}
  - {id: bundled, name: Bundled, create: ./create, gitAccess: none}
  - {id: malformed, name: Malformed, create: ./create, gitAccess: null}
`)

  expect(hooks?.environmentRecipes).toEqual([
    { id: 'legacy', name: 'Legacy', create: './create' },
    { id: 'bundled', name: 'Bundled', create: './create', gitAccess: 'none' }
  ])
  expect(hooks?.environmentRecipeDiagnostics).toMatchObject([{ index: 2, field: 'gitAccess' }])
})
