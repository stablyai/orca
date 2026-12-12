import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { DirectRouteController } from './direct-route-controller'
import {
  RouteError,
  RouteEditSchema,
  type RouteNotice,
  type RouteProblem,
  type RouteSnapshot
} from './route-preferences'

export const RouteCommandSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('listRoutes') }),
    z.object({ kind: z.literal('refreshRoutes') }),
    z.object({
      kind: z.literal('mutateRoutes'),
      revision: z.number().int().nonnegative(),
      edit: RouteEditSchema
    }),
    z.object({ kind: z.literal('testRoute'), id: z.string().min(1).max(48) }),
    z.object({ kind: z.literal('connectVia'), id: z.string().min(1).max(48) })
  ])
)
export type RouteCommand = z.infer<typeof RouteCommandSchema>
export type RouteReply =
  | { ok: true; snapshot: RouteSnapshot; notice?: RouteNotice }
  | { ok: false; problem: RouteProblem }

export type RouteCommands = {
  routes: (environmentId: string, command: RouteCommand) => Promise<RouteReply>
  onRoutesChanged: (listener: (id: string) => void) => () => void
}

export async function runRouteCommand<T>(
  routes: DirectRouteController<T>,
  command: RouteCommand
): Promise<RouteReply> {
  try {
    switch (command.kind) {
      case 'listRoutes':
        break
      case 'refreshRoutes':
        await routes.refresh(true)
        break
      case 'mutateRoutes': {
        const notice = await routes.edit(command.edit, command.revision)
        return { ok: true, snapshot: routes.snapshot(), notice }
      }
      case 'testRoute':
        await routes.test(command.id)
        break
      case 'connectVia':
        await routes.connectVia(command.id)
        break
    }
    return { ok: true, snapshot: routes.snapshot() }
  } catch (error) {
    return { ok: false, problem: error instanceof RouteError ? error.problem : 'unreachable' }
  }
}
