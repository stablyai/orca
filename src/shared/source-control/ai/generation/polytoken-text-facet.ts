import type { GenerationArgument } from './generation-argument'

export const POLYTOKEN_TASK_DIRECTORY = '{task-directory}'

export function polytokenTextFacet(generated: readonly GenerationArgument[], prefixLength: number) {
  const index = generated.indexOf(POLYTOKEN_TASK_DIRECTORY)
  if (index === -1) {
    throw new Error('Missing Polytoken task directory')
  }
  return { ...POLYTOKEN_TEXT_FACET, argIndex: prefixLength + index }
}

// exec otherwise inherits the user's facet, which may grant shell and write access.
const POLYTOKEN_TEXT_FACET = {
  name: 'orca-text.md',
  passDirectory: true,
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
