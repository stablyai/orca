// Right after a `**` at the start or end of a quoted path: `"**/*.ts"`, `"!**/test/*"`, `"src/**"`.
function quotedGlobStars(quote: string): string {
  // A `**` inside must be a whole path part, so `"**/usr/bin** is a path"` and `"**/usr**/bin"` stay bold.
  const path = String.raw`(?:[\w.{},/-]|(?<!\*)\*(?!\*)|(?<=[/"'!])\*\*(?=/)|(?<=/)\*\*(?=${quote}))`
  // `"**/**"` alone is more likely the middle of `**"A"**/**"B"**`.
  const start = String.raw`(?<=${quote}!?\*\*)(?=/(?!\*\*${quote})${path}+${quote})`
  const end = String.raw`(?=${quote})(?<=${quote}!?${path}*/\*\*)(?<!${quote}\*\*/\*\*)`
  return `${start}|${end}`
}

// Why: a glob `**` between path separators, before an extension or at either end of a quoted path
// (`src/**/x`, `src/**.ts`, `"**/*.ts"`) is text, even inside bold, so emphasis patterns must not
// open or close on it. It starts with the literal stars so Hermes skips other characters quickly.
export const GLOB_DOUBLE_STAR_PATTERN = String.raw`\*\*(?:(?<=[/\\]\*\*)(?=[/\\]|\.\w)|${quotedGlobStars('"')}|${quotedGlobStars("'")})`
