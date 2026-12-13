// A cloud bot's schedules as C1 routes (cloud-bots-schedule-wire.ts): list, create, edit (pause and
// resume are edits), stop, run now, run history and the next-run preview the editor shows.
import {
  CreateScheduleRequest,
  ListScheduleFiresQuery,
  ListScheduleFiresResponse,
  ListSchedulesResponse,
  PatchScheduleRequest,
  PreviewScheduleRequest,
  PreviewScheduleResponse,
  RunScheduleResponse,
  ScheduleId,
  ScheduleResponse
} from '../cloud-bots/cloud-bots-schedule-wire'
import { MutationOnlyRequest } from '../cloud-bots/cloud-bots-wire'
import { BASE, InvalidParams, bot, query, seg, type Route } from './cloud-bots-route-paths'

export type ScheduleOp =
  | 'listSchedules'
  | 'createSchedule'
  | 'patchSchedule'
  | 'stopSchedule'
  | 'runSchedule'
  | 'listScheduleFires'
  | 'previewSchedule'

const schedule = (p: { botId: string; scheduleId: string }): string =>
  `${bot(p)}/schedules/${seg(ScheduleId, p.scheduleId)}`

export const SCHEDULE_ROUTES: { [K in ScheduleOp]: Route<K> } = {
  listSchedules: {
    method: 'GET',
    path: (p) => `${bot(p)}/schedules`,
    response: ListSchedulesResponse
  },
  createSchedule: {
    method: 'POST',
    path: (p) => `${bot(p)}/schedules`,
    body: CreateScheduleRequest,
    response: ScheduleResponse
  },
  patchSchedule: {
    method: 'PATCH',
    path: schedule,
    body: PatchScheduleRequest,
    response: ScheduleResponse
  },
  stopSchedule: {
    method: 'POST',
    path: (p) => `${schedule(p)}/stop`,
    body: MutationOnlyRequest,
    response: ScheduleResponse
  },
  runSchedule: {
    method: 'POST',
    path: (p) => `${schedule(p)}/run`,
    body: MutationOnlyRequest,
    response: RunScheduleResponse
  },
  listScheduleFires: {
    method: 'GET',
    path: (p) => {
      const parsed = ListScheduleFiresQuery.safeParse({ before: p.before, limit: p.limit })
      if (!parsed.success) {
        throw new InvalidParams()
      }
      return `${schedule(p)}/fires${query(parsed.data)}`
    },
    response: ListScheduleFiresResponse
  },
  previewSchedule: {
    method: 'POST',
    path: () => `${BASE}/schedules/preview`,
    body: PreviewScheduleRequest,
    response: PreviewScheduleResponse
  }
}
