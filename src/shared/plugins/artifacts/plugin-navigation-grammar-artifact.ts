export const PLUGIN_NAVIGATION_GRAMMAR_MAX_BYTES = 8 * 1024 * 1024
export const PLUGIN_NAVIGATION_QUERY_MAX_BYTES = 256 * 1024

const PARSER_EXPORT = /^(?:tree_sitter_\w+|__wasm_call_ctors|__wasm_apply_data_relocs)$/
// Four LEB128 numbers of at most five bytes each.
const MEMORY_INFO_MAX_BYTES = 20

/** True when the section holds one memory-info entry and nothing else, such as a library to link. */
function hasOnlyMemoryInfo(section: ArrayBuffer): boolean {
  const [type, size, ...numbers] = new Uint8Array(section)
  return (
    type === 1 &&
    size === numbers.length &&
    numbers.length <= MEMORY_INFO_MAX_BYTES &&
    numbers.filter((byte) => byte < 128).length === 4 &&
    numbers.at(-1)! < 128
  )
}

/**
 * Why: tree-sitter's loader evals JavaScript that a module carries in its `__em_js__*` and
 * `__start_em_asm` exports, and fetches the libraries its `dylink.0` section names. Plugins with
 * only content install without approval, so only a plain parser may reach that loader.
 */
export async function assertPlainTreeSitterParser(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  const module = await WebAssembly.compile(bytes)
  const extraExport = WebAssembly.Module.exports(module).find(
    ({ name }) => !PARSER_EXPORT.test(name)
  )
  if (extraExport) {
    throw new Error(`exports "${extraExport.name}", which a tree-sitter parser does not need`)
  }
  const linking = WebAssembly.Module.customSections(module, 'dylink.0')
  if (
    linking.length !== 1 ||
    !hasOnlyMemoryInfo(linking[0]) ||
    WebAssembly.Module.customSections(module, 'dylink').length > 0
  ) {
    throw new Error('is not a standalone parser built with `tree-sitter build --wasm`')
  }
}
