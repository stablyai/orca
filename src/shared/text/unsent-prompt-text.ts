/** Unsent text keeps its trailing spaces so what is typed next starts a new word, not extends the last one. */
export function unsentPromptText(prompt: string): string {
  const trimmed = prompt.trim()
  const tail = prompt.slice(prompt.trimEnd().length)
  return trimmed && /^[ \t]+$/.test(tail) ? `${trimmed}${tail}` : trimmed
}
