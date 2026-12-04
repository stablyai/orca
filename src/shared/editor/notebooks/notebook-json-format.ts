/**
 * The indent the file was written with: Jupyter writes one space, other tools two, a tab or none.
 * Re-serializing with it keeps an edit from growing a large notebook by reformatting it.
 */
function notebookIndent(content: string): string {
  const open = content.indexOf('{')
  let lineStart = open + 1
  if (content.startsWith('\r\n', lineStart)) {
    lineStart += 2
  } else if (content.startsWith('\n', lineStart)) {
    lineStart += 1
  } else {
    return ''
  }
  let end = lineStart
  while (content[end] === ' ' || content[end] === '\t') {
    end += 1
  }
  return content.slice(lineStart, end)
}

/** Writes an edited notebook in the formatting it was read in, so the file grows only by the edit. */
export function serializeNotebookLike(root: Record<string, unknown>, original: string): string {
  const text = JSON.stringify(root, null, notebookIndent(original))
  return original.endsWith('\n') ? `${text}\n` : text
}
