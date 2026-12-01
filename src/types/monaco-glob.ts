declare module 'monaco-editor/esm/vs/base/common/glob.js' {
  export function parse(
    pattern: string,
    options?: { ignoreCase?: boolean }
  ): (path: string) => boolean
}
