import type { GenerationArgument } from './generation-argument'

export const POLYTOKEN_TASK_DIRECTORY = '{task-directory}'

export function polytokenTextFacet(generated: readonly GenerationArgument[], prefixLength: number) {
  const directoryArgIndices = ['--working-dir', '--facets-dir'].map((flag) => {
    const index = generated.indexOf(flag) + 1
    if (!index || generated[index] !== POLYTOKEN_TASK_DIRECTORY) {
      throw new Error(`Missing Polytoken task directory for ${flag}`)
    }
    return prefixLength + index
  })
  return { ...POLYTOKEN_TEXT_FACET, directoryArgIndices }
}

// Project facets take precedence over --facets-dir, so exec must also run outside the workspace.
const POLYTOKEN_TEXT_FACET = {
  name: 'orca-text.md',
  content: `---
name: orca-text
description: Generate text from the supplied input.
polytoken:
  tools: []
  skills_deny: [tag!ALL]
  tools_deny: [tool_search, mcp_list_resources, mcp_read_resource, scratch_file_read, scratch_file_read_hashline, scratch_file_write, scratch_file_edit_search_replace, scratch_file_edit_hashline, scratch_patch_edit]
---
Answer the supplied text generation request using only the provided input.
`
}
