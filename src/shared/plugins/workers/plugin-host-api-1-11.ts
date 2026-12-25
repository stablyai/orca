import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Provisional release floor for host API 1.11 (`editor.open` locator), for plugins that
 *  require it in `engines.orca`; the next release after `PLUGIN_STATUS_BAR_ALIGNMENT_SINCE` (1.4.300). */
export const PLUGIN_HOST_API_1_11_SINCE = '1.4.301'

export const PLUGIN_EDITOR_LOCATOR_MAX_LENGTH = 1024

/** A fragment-style locator forwarded to a plugin custom editor; no control characters. */
export function isPluginEditorLocator(locator: string): boolean {
  if (locator.length === 0 || locator.length > PLUGIN_EDITOR_LOCATOR_MAX_LENGTH) {
    return false
  }
  for (let i = 0; i < locator.length; i += 1) {
    const code = locator.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) {
      return false
    }
  }
  return true
}

export const pluginEditorLocatorSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(PLUGIN_EDITOR_LOCATOR_MAX_LENGTH)
    .refine(isPluginEditorLocator, 'locator must not contain control characters')
)
