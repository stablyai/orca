// GJC's synthetic provider namespace identifies presets in its ACP Model menu.
export const GAJAE_CODE_PRESET_PROVIDER = 'gajae-code'
const PRESET_PREFIX = `${GAJAE_CODE_PRESET_PROVIDER}/`

export function gajaeCodePresetModelId(presetId: string): string {
  return `${PRESET_PREFIX}${presetId}`
}

/** The ACP write can persist non-preset selections, including role aliases. This is independent
 * of whether an inventory happened to list the selection. Use Orca's canonical picker ID. */
export function gajaeCodeModelSavesDefault(id: string): boolean {
  return !id.startsWith(PRESET_PREFIX)
}

export function gajaeCodeModelSelection(id: string): { kind: 'preset' | 'model'; id: string } {
  return id.startsWith(PRESET_PREFIX)
    ? { kind: 'preset', id: id.slice(PRESET_PREFIX.length) }
    : { kind: 'model', id }
}
