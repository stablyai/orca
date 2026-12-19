import { describe, expect, it } from 'vitest'
import { parseWorkspaceReferenceUrl } from './workspace-reference-identity'

describe('Azure DevOps pull request URLs without a project segment', () => {
  it.each([
    'https://mscodehub.visualstudio.com/_git/WindowsAI/pullrequest/4542',
    'https://mscodehub.visualstudio.com/_git/WindowsAI/pullrequest/4542?_a=overview'
  ])('parses %s as an Azure DevOps pull request', (url) => {
    expect(parseWorkspaceReferenceUrl(url)).toEqual({
      provider: 'azure-devops',
      type: 'pr',
      number: 4542,
      url: 'https://mscodehub.visualstudio.com/_git/WindowsAI/pullrequest/4542'
    })
  })
})
