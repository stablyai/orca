// Leaves out names hosts and containers use as filesystem roots, such as /app, /src and /data.
const MODULE_ALIAS_REFERENCE =
  /^@\/(?:components|hooks|lib|utils|types|styles|assets|features|stores?|layouts|constants|contexts|helpers|pages|services)(?![\w-])/

/** An unquoted `@/components/…` token reads as an import path, not as an attached file. */
export function isModuleAliasReference(token: string): boolean {
  return MODULE_ALIAS_REFERENCE.test(token)
}
