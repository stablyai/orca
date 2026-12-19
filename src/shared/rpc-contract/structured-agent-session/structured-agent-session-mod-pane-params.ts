import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  AGENT_SESSION_MOD_PANE_ID_PATTERN,
  AGENT_SESSION_MOD_SITE_COMPONENTS
} from '../../agent-session/mod-panes/agent-session-mod-panes'
import { SessionId } from './structured-agent-session-identifiers'

const readerId = () => z.string().min(1).max(64).optional()

export const AgentSessionModPanesSubscribeParams = lazyZodSchema(() =>
  z.object({ sessionId: SessionId, reader: readerId() }).strict()
)

export const AgentSessionModPaneParams = lazyZodSchema(() => {
  const paneId = z.string().regex(AGENT_SESSION_MOD_PANE_ID_PATTERN)
  const component = z.enum(AGENT_SESSION_MOD_SITE_COMPONENTS)
  const instanceId = z.string().min(1).max(512)
  // Claude Code's own bounds on a press, field or pick.
  const handle = {
    plugin: z.string().min(1).max(256),
    handle: z.number().int(),
    key: z.string().max(10_000).optional()
  }
  const value = z.string().max(16_384)
  const cells = z.number().int().min(1).max(1000)
  const surface = z.enum(['desktop', 'mobile']).optional()
  const client = {
    plugin: z.string().min(1).max(256),
    client: z.string().min(1).max(10_000),
    module: z.string().min(1).max(1024),
    component: z.union([component, z.literal('Pane')]),
    instanceId,
    surface
  }
  return z
    .object({
      sessionId: SessionId,
      operation: z.discriminatedUnion('action', [
        z
          .object({ action: z.literal('render'), paneId, columns: cells, rows: cells, surface })
          .strict(),
        z
          .object({
            action: z.literal('render-site'),
            component,
            instanceId,
            props: z.record(z.string(), z.unknown()),
            columns: cells,
            rows: cells,
            surface
          })
          .strict(),
        z
          .object({
            action: z.literal('press'),
            ...handle,
            href: z.string().max(2048).optional(),
            reader: readerId(),
            surface
          })
          .strict(),
        z.object({ action: z.literal('claim'), askId: z.string().min(1).max(64) }).strict(),
        z
          .object({
            action: z.literal('answer'),
            askId: z.string().min(1).max(64),
            claimId: z.string().min(1).max(64),
            done: z.boolean(),
            text: z.string().max(1_000_000).optional(),
            cursor: z.number().int().min(0).optional()
          })
          .strict(),
        z
          .object({
            action: z.literal('input'),
            ...handle,
            paneId: instanceId,
            component: component.optional(),
            kind: z.enum(['change', 'submit']),
            value,
            surface
          })
          .strict(),
        z
          .object({
            action: z.literal('select'),
            ...handle,
            paneId: instanceId,
            component: component.optional(),
            value,
            surface
          })
          .strict(),
        z
          .object({ action: z.literal('client-module'), plugin: z.string().min(1).max(256) })
          .strict(),
        z.object({ action: z.literal('client-message'), ...client, data: z.unknown() }).strict(),
        z
          .object({
            action: z.literal('client-press'),
            ...client,
            element: z.string().max(10_000),
            event: z.discriminatedUnion('type', [
              z.object({ type: z.literal('press') }).strict(),
              z
                .object({ type: z.literal('input'), kind: z.enum(['change', 'submit']), value })
                .strict(),
              z.object({ type: z.literal('select'), value }).strict()
            ])
          })
          .strict(),
        z.object({ action: z.literal('close'), paneId }).strict(),
        z.object({ action: z.literal('show'), paneId }).strict(),
        z.object({ action: z.literal('focus'), paneId: paneId.nullable() }).strict()
      ])
    })
    .strict()
})
