// Why: a glob `**` between path separators, before an extension or at the start of a quoted path
// (`src/**/x`, `src/**.ts`, `"**/*.ts"`) is text, even inside bold, so emphasis patterns must not
// open or close on it.
export const GLOB_DOUBLE_STAR_PATTERN = String.raw`(?:(?<=[/\\])\*\*(?=[/\\]|\.\w)|(?<=["']!?)\*\*(?=/(?:\*\.)?[\w.{},/-]+["']))`
