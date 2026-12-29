// Why: a glob `**` between path separators or before an extension (`src/**/x`, `src/**.ts`) is
// text, even inside bold, so emphasis patterns must not open or close on it.
export const GLOB_DOUBLE_STAR_PATTERN = String.raw`(?<=[/\\])\*\*(?=[/\\]|\.\w)`
