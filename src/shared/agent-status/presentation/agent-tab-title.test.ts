import { expect, it } from 'vitest'
import { deriveGeneratedTabTitle } from './agent-tab-title'

it.each([
  ['Upgrade the project to .NET 9', 'Upgrade the project to .NET 9'],
  ['Create an ASP.NET app', 'Create an ASP.NET app'],
  ['Fix System.Text.Json serialization', 'Fix System.Text.Json serialization'],
  ['Fix the README.MD typo', 'Fix the README.MD typo'],
  ['.NET 9 upgrade', '.NET 9 upgrade'],
  ['Fix the C++ build', 'Fix the C++ build'],
  ['Write a C# parser', 'Write a C# parser'],
])('keeps the name in %s', (prompt, expected) => {
  expect(deriveGeneratedTabTitle(prompt)).toBe(expected)
})

it('still splits a sentence-ending dot and drops standalone markers', () => {
  expect(deriveGeneratedTabTitle('Fix the bug. Then test the build')).toBe('Fix the bug')
  expect(deriveGeneratedTabTitle('+ add a button')).toBe('Add a button')
  expect(deriveGeneratedTabTitle('# heading text')).toBe('Heading text')
})
