import type { LabToolCall } from '../scenarios/lab-script.ts'

/** Splits a reply into the few words at a time that a model streams. */
export function chunksOf(text: string): string[] {
  return (
    text.match(/\s*\S+/g)?.reduce<string[]>((chunks, word, index) => {
      if (index % 3 === 0) {
        chunks.push(word)
      } else {
        chunks[chunks.length - 1] += word
      }
      return chunks
    }, []) ?? []
  )
}

/** How the panel names a call. */
export function callLabel(call: LabToolCall): string {
  switch (call.tool) {
    case 'command':
      return call.command
    case 'search':
      return `Search ${call.pattern}`
    case 'web-search':
      return `Web search ${call.query}`
    case 'mcp':
      return `${call.server} ${call.name}`
    case 'read':
    case 'edit':
    case 'create':
      return `${call.tool} ${call.path.split('/').at(-1)}`
  }
}
