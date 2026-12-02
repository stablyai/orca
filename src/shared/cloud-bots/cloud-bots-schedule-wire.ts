// C1 additions for schedules (DESIGN 4.2, 13.12, L15; WS-13), all additive. Rules: see cloud-bots-wire.ts.
// A schedule fires its bot on a five-field cron rule in an IANA zone, with Routines' semantics: a
// 15-minute floor, DST handled as a person reads it, one run for the latest slot inside the grace
// window (older ones are `missed`), and a fire skipped while the schedule's last run is still open.
// - GET    /v1/cloud-bots/:botId/schedules                       (inspect)
// - POST   /v1/cloud-bots/:botId/schedules                       (configure)
// - GET    /v1/cloud-bots/:botId/schedules/:scheduleId           (inspect)
// - PATCH  /v1/cloud-bots/:botId/schedules/:scheduleId           (configure): edit, pause, resume
// - POST   /v1/cloud-bots/:botId/schedules/:scheduleId/stop      (configure): terminal
// - POST   /v1/cloud-bots/:botId/schedules/:scheduleId/run       (ask): start it now, by hand
// - GET    /v1/cloud-bots/:botId/schedules/:scheduleId/fires     (inspect): its run history
// - POST   /v1/cloud-bots/schedules/preview                      the next-run display while editing
import * as z from 'zod'
import {
  BotId,
  ConversationId,
  EpochMs,
  EventId,
  RequestId,
  RouteId,
  RunId,
  UserId,
  WireVersion,
  openEnum
} from './cloud-bots-wire-primitives'

const HEX24 = '[0-9a-f]{24}'
export const ScheduleId = z
  .string()
  .regex(new RegExp(`^cbj_${HEX24}$`), 'expected cbj_ plus 24 lowercase hex')

export const SCHEDULE_STATES = ['active', 'paused', 'stopped'] as const
export const SCHEDULE_CONVERSATION_MODES = ['new', 'single'] as const
export const SCHEDULE_FIRE_OUTCOMES = [
  'accepted',
  'skipped_overlap',
  'skipped_capacity',
  'refused',
  'missed'
] as const

const ScheduleName = z.string().trim().min(1).max(80)
const SchedulePrompt = z.string().trim().min(1).max(8_000)
/** Five fields, the desktop's dialect. The server validates it (and the floor) and says why not. */
const Cron = z.string().trim().min(9).max(256)
/** An IANA zone name, such as America/New_York. */
const TimeZone = z.string().min(1).max(64)

// ---------------------------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------------------------

/** One slot or manual start and what came of it. */
export const ScheduleFireView = z.looseObject({
  fireKey: z.string(),
  kind: openEnum(['scheduled', 'manual']),
  /** The slot it was for; null for a manual start. */
  slotAt: EpochMs.nullable(),
  outcome: openEnum(SCHEDULE_FIRE_OUTCOMES),
  /**
   * refused: `{refusal}`; skipped_overlap: `{openRunId, phase}`; missed: `{dueAt, seenAt, missedSlots,
   * ranSlot?}`; accepted: null, or `{joinedOpenRun: true}` when it joined a run already open.
   */
  detail: z.record(z.string(), z.unknown()).nullable(),
  eventId: EventId.nullable(),
  conversationId: ConversationId.nullable(),
  runId: RunId.nullable(),
  requestedByUserId: UserId.nullable(),
  at: EpochMs
})
export type ScheduleFireView = z.infer<typeof ScheduleFireView>

/** The fixed rules a schedule fires by, shown with it. */
export const SchedulePolicyView = z.looseObject({
  missed: openEnum(['latest_within_grace']),
  graceMs: z.number().int().nonnegative(),
  overlap: openEnum(['skip']),
  minIntervalMinutes: z.number().int().positive()
})

export const ScheduleView = z.looseObject({
  scheduleId: ScheduleId,
  botId: BotId,
  /** Its route (source `schedule`), listed with the bot's routes. */
  routeId: RouteId,
  name: z.string(),
  prompt: z.string(),
  cron: z.string(),
  timezone: z.string(),
  /** new: a conversation per fire. single: one conversation, a new run per fire. */
  conversationMode: openEnum(SCHEDULE_CONVERSATION_MODES),
  state: openEnum(SCHEDULE_STATES),
  /** The next slot; null while paused or stopped, or when the rule never fires again. */
  nextRunAt: EpochMs.nullable(),
  policy: SchedulePolicyView,
  lastFire: ScheduleFireView.nullable(),
  /** Names the version a PATCH edits. */
  etag: z.string(),
  createdByUserId: UserId,
  createdAt: EpochMs,
  updatedAt: EpochMs,
  stateChangedByUserId: UserId.nullable(),
  stateChangedAt: EpochMs.nullable()
})
export type ScheduleView = z.infer<typeof ScheduleView>

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

// GET /v1/cloud-bots/:botId/schedules
export const ListSchedulesResponse = z.looseObject({ schedules: z.array(ScheduleView) })

// POST /v1/cloud-bots/:botId/schedules -> 201
export const CreateScheduleRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  name: ScheduleName,
  prompt: SchedulePrompt,
  cron: Cron,
  timezone: TimeZone,
  conversationMode: z.enum(SCHEDULE_CONVERSATION_MODES),
  /** Default active. */
  state: z.enum(['active', 'paused']).optional()
})
export const ScheduleResponse = z.looseObject({ schedule: ScheduleView })

// PATCH /v1/cloud-bots/:botId/schedules/:scheduleId
// Resuming, or changing the rule, sets the next run from now: slots that passed are not run.
export const PatchScheduleRequest = z.strictObject({
  v: WireVersion,
  requestId: RequestId,
  expectedEtag: z.string().min(1).max(64),
  name: ScheduleName.optional(),
  prompt: SchedulePrompt.optional(),
  cron: Cron.optional(),
  timezone: TimeZone.optional(),
  conversationMode: z.enum(SCHEDULE_CONVERSATION_MODES).optional(),
  state: z.enum(['active', 'paused']).optional()
})

// POST /v1/cloud-bots/:botId/schedules/:scheduleId/stop -> {schedule}. Body {v, requestId}
// (MutationOnlyRequest). A run already open is left to the run's own stop.

// POST /v1/cloud-bots/:botId/schedules/:scheduleId/run -> 202. Body {v, requestId}.
// The fire says what happened: accepted (with its run), skipped_overlap, skipped_capacity, refused.
export const RunScheduleResponse = z.looseObject({
  fire: ScheduleFireView,
  conversationId: ConversationId.nullable(),
  runId: RunId.nullable()
})

// GET /v1/cloud-bots/:botId/schedules/:scheduleId/fires?before&limit (newest first). `before` is
// the previous page's opaque `nextBefore`.
export const ListScheduleFiresQuery = z.strictObject({
  before: z.string().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional()
})
export const ListScheduleFiresResponse = z.looseObject({
  fires: z.array(ScheduleFireView),
  /** Opaque; pass it back as `before` for the next page. */
  nextBefore: z.string().nullable()
})

// POST /v1/cloud-bots/schedules/preview (any member): validates a rule and lists its next runs.
export const PreviewScheduleRequest = z.strictObject({
  v: WireVersion,
  cron: Cron,
  timezone: TimeZone,
  count: z.number().int().min(1).max(10).optional()
})
export const PreviewScheduleResponse = z.looseObject({
  ok: z.boolean(),
  /** invalid_cron | invalid_timezone | too_frequent, when not ok. */
  reason: z.string().optional(),
  nextRuns: z.array(EpochMs),
  policy: SchedulePolicyView
})
