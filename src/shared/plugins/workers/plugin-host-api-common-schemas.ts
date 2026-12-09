import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PLUGIN_HOST_ID_MAX_LENGTH = 1024
export const PLUGIN_HOST_TEXT_MAX_LENGTH = 4096

export const pluginWorkspaceIdSchema = lazyZodSchema(() =>
  z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH)
)
export const pluginTerminalIdSchema = lazyZodSchema(() =>
  z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH)
)
