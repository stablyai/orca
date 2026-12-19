import associations from './monaco-language-associations.json'

// Generated metadata avoids importing Monaco during session restoration.
const filenames = new Map<string, string>()
const extensions = new Map<string, string>()
// Like Monaco, later registrations win ambiguous associations such as .pp.
for (const language of associations) {
  for (const filename of language.filenames) {
    filenames.set(filename.toLowerCase(), language.id)
  }
  for (const extension of language.extensions) {
    extensions.set(extension.toLowerCase(), language.id)
  }
}
// Only compound suffixes need a longest-match scan.
const compound = [...extensions.keys()]
  .filter((ext) => ext.includes('.', 1))
  .sort((a, b) => b.length - a.length)

export function detectMonacoFilenameLanguage(filename: string): string | undefined {
  return detectLowercaseMonacoLanguage(filename.toLowerCase())
}
export function detectLowercaseMonacoLanguage(lowerName: string): string | undefined {
  const exact = filenames.get(lowerName)
  if (exact) {
    return exact
  }
  const dot = lowerName.lastIndexOf('.')
  if (dot === -1) {
    return undefined
  }
  const suffix = compound.find((extension) => lowerName.endsWith(extension))
  return extensions.get(suffix ?? lowerName.slice(dot))
}
