// What an Orca Cloud takes beyond the contract version, from its hello answer; this Orca sends those
// only to a cloud that lists them.
export const CONNECTOR_CLOUD_FEATURES = [
  'review',
  'workers',
  'webhooks',
  'triggers.inThread',
  // `connector.act` (connector-action-contract.ts).
  'actions',
  // A rule's places and subject may be refs, and find takes `of` and marks exact matches.
  'refs',
  // A rule's `from` and `onOwnerMessage`.
  'triggers.people',
  // A bot's own Slack app in several workspaces; an older cloud refuses a second one.
  'slack.teams',
  // `connector.act` places, and a whole workspace (linear:<org>:workspace) as a rule's place.
  'places',
  // find's `search` (connector-action-contract.ts), on the sources whose find capability lists it.
  'find.search',
  // The set verb's `fields`, on the sources whose set capability is on.
  'set',
  // post's `title`, `fields` and `parent`: a new issue, on the sources whose post capability lists it.
  'create',
  // More bots than one hello lists go in pages its hello names; an older cloud takes the first page.
  'bots.pages',
  // reply's `stage` and `files`: a reply's words and several files as one post.
  'reply.files',
  // One chat owns a thread: the acts-for and unlinked events, and the chat_gone refusal.
  'threads.owner',
  // A rule's `fromOwner`: a GitHub pull request the owner opened starts it, and comes with its head.
  'triggers.own',
  // GitHub's newer events (GITHUB2_EVENT_KINDS in automation-event-triggers.ts) and a rule's `label`.
  'triggers.github2',
  // github.workflow_finished and a rule's `run` (WORKFLOW_EVENT_KINDS in automation-github-triggers.ts).
  'triggers.workflows',
  // github.ci_finished (CI_FINISHED_EVENT_KINDS in automation-github-triggers.ts).
  'triggers.ci_finished',
  // github.release_published (RELEASE_EVENT_KINDS in automation-github-triggers.ts); its GitHub App may read code.
  'triggers.releases',
  // A rule's `exceptFrom` (except= on --on): never these people's events.
  'triggers.except',
  // A Linear rule's `project` (project= on --on), and find's `of: 'project'`.
  'triggers.project',
  // A file's bytes go straight between the CLI and the source: reply and attach stage an `upload`
  // and post its `files`; read's `stream` answers a link to the bytes. No Orca size cap.
  'files.direct',
  // The owner's Orca-typed messages post into the chat's Slack thread (connector-slack-mirror-contract.ts).
  'slack.mirror'
] as const
export type ConnectorCloudFeature = (typeof CONNECTOR_CLOUD_FEATURES)[number]

/** The cloud reads a prompt's `raisedBy` and routes or masks it by it, so a bot link's prompts from
 *  turns its conversation didn't ask for may go to it. Its own constant, as the cloud's contract
 *  keeps it: without it this Orca sends those prompts nowhere. */
export const CONNECTOR_CLOUD_PROMPTS_AUDIENCE_FEATURE = 'prompts.audience'

/** The cloud marks a thread reply that @mentions the bot (`mentioned`), which is what brings back a
 *  bot that left the thread; without it no bot leaves a thread on that cloud. */
export const CONNECTOR_CLOUD_MENTIONED_FEATURE = 'sends.mentioned'

/** The cloud supports `orca bot reply --leave-thread` on Discord guild threads (silence + reopen). */
const CONNECTOR_CLOUD_DISCORD_LEAVE_THREAD_FEATURE = 'discord.leaveThread'

/** The cloud posts in a Discord channel, outside any conversation. */
export const CONNECTOR_CLOUD_DISCORD_POST_FEATURE = 'discord.post'

/** The cloud lists the channels a bot's results can go to. */
export const CONNECTOR_CLOUD_RESULT_PLACES_FEATURE = 'results.places'

/** The cloud takes a turn's answer up to maxLongAnswerBytes; without it this Orca keeps to
 *  maxLastAssistantMessageBytes. Its own constant, as the cloud's contract keeps it. */
export const CONNECTOR_CLOUD_LONG_ANSWERS_FEATURE = 'answers.long'

/** The cloud takes a post's `postAt` and has the source post it then. Its own constant, as the
 *  cloud's contract keeps it. */
export const CONNECTOR_CLOUD_POST_SCHEDULE_FEATURE = 'post.schedule'

/** The cloud takes the verbs for Slack's own surfaces (pin, canvas, list, scheduled). Its own
 *  constant, as the cloud's contract keeps it. */
export const CONNECTOR_CLOUD_SLACK_TOOLS_FEATURE = 'slack.tools'

/** The cloud takes a reply's `choices` and routes a press of one as its presser's message. Its own
 *  constant, as the cloud's contract keeps it. */
export const CONNECTOR_CLOUD_REPLY_CHOICES_FEATURE = 'reply.choices'

/** The cloud attaches `choice: { postId, index }` on routed choice-button presses and honours
 *  `clearChoices: true` on `edit` to drop kept buttons. Its own constant, as the cloud's contract
 *  keeps it. */
export const CONNECTOR_CLOUD_REPLY_CHOICES_REF_FEATURE = 'reply.choices.ref'

/** The cloud takes a reply's `card` and posts it to Slack. Its own constant, as the cloud's
 *  contract keeps it. */
export const CONNECTOR_CLOUD_REPLY_CARD_FEATURE = 'reply.card'

/** The cloud takes a proactive Slack post's `card`. */
export const CONNECTOR_CLOUD_POST_CARD_FEATURE = 'post.card'

/** The cloud takes the `activity` event and shows what a running turn is doing. Its own constant,
 *  as the cloud's contract keeps it. */
export const CONNECTOR_CLOUD_TURN_ACTIVITY_FEATURE = 'turn.activity'

/** The cloud renders a quiet Slack worker status line from `{ open, active }` counts. Its own
 *  constant, as the cloud's contract keeps it. */
export const CONNECTOR_CLOUD_WORKERS_STATUS_FEATURE = 'workers.status'

/** The cloud keeps a bot's sharedWith, serves the shares routes and sends the share deliveries
 *  (cloud/packages/connector-contract/src/share-messages.ts); this Orca lists it once it takes them.
 *  Its own constant, as the cloud's contract keeps it. */
export const CONNECTOR_CLOUD_BOT_SHARES_FEATURE = 'bots.shares'

/** Listed by this Orca, which reads `sharesHeld` in a hello's answer: the ids of the shares the cloud
 *  holds for this machine. */
export const CONNECTOR_SHARES_HELD_FEATURE = 'shares.held'

/** Listed by this Orca, which names an existing teammate share from a repeat share_resolved's `name`;
 *  the cloud backfills names only to a machine that lists it. Its own constant, as the cloud's
 *  contract keeps it. */
export const CONNECTOR_SHARE_NAMES_FEATURE = 'shareNames'

/** Listed by an Orca that keeps a phone's own share_accept to chat, and connected only while its signed
 *  pass counts; the cloud takes such an accept only for a machine that lists it. Its own constant, as
 *  the cloud's contract keeps it. */
export const CONNECTOR_SHARE_PHONES_FEATURE = 'shares.phones'

/** Listed by this Orca, which keeps a reply outbox, and by a cloud that takes its `reply` events.
 *  Its own constant, as the cloud's contract keeps it. */
export const CONNECTOR_REPLIES_OUTBOX_FEATURE = 'replies.outbox'

/** The cloud shows a usage-limit pause this Orca will resume (turn-ended `resumes`) as paused. Its
 *  own constant, as the cloud's contract keeps it. */
export const CONNECTOR_REPLIES_PAUSED_FEATURE = 'replies.paused'

/** The cloud takes a reply's `stop_covered` outcome (a message a person's Stop took back with the
 *  turn it stopped, told by that turn's own notice). Its own constant, as the cloud's contract keeps
 *  it. */
export const CONNECTOR_REPLIES_STOP_COVERED_FEATURE = 'replies.stopCovered'

/** The cloud reads an answered prompt's `closed`. Its own constant, as the cloud's contract keeps
 *  it. */
export const CONNECTOR_CLOUD_PROMPTS_CLOSED_FEATURE = 'prompts.closed'

/** This Orca takes a send's `resume` (Resume on a failed turn's status). Its own constant, as the
 *  cloud's contract keeps it. */
export const CONNECTOR_RESUME_FEATURE = 'resume'

/** Both peers list this once host-only item-ask sync and typed item_answer delivery are active.
 *  Kept unadvertised until activation. */
export const CONNECTOR_ITEM_ASK_CARD_FEATURE = 'item.ask.card'
/** Listed beside it while the cloud posts no new cards; open ones still close and take answers. */
export const CONNECTOR_ITEM_ASK_CARDS_OFF_FEATURE = 'item.ask.card.off'
/** Listed by a host that periodically refreshes open Slack question cards and handles poll refills. */
export const CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE = 'item.ask.card.refresh'

/** The cloud reads `source` on `/v1/connector/actions` to scope resolution strictly to that app. */
export const CONNECTOR_CLOUD_SCOPED_ACTIONS_FEATURE = 'actions.source'

/** Listed only for an account Teams is switched on for: without it this Orca asks, sends and shows
 *  nothing of Teams. Its own constant, as the cloud's contract keeps it. */
export const CONNECTOR_CLOUD_TEAMS_FEATURE = 'teams'

/** False while nobody can say. */
export const listsTeams = (cloudFeatures: ReadonlySet<string> | null | undefined): boolean =>
  cloudFeatures?.has(CONNECTOR_CLOUD_TEAMS_FEATURE) === true

/** Beside `teams`: a rule may be about a channel there. */
export const CONNECTOR_CLOUD_TEAMS_TRIGGERS_FEATURE = 'triggers.teams'

/** Beside `teams`: the cloud takes a setup that a teammate of a shared bot began. */
const CONNECTOR_CLOUD_TEAMS_TEAMMATE_SETUP_FEATURE = 'teams.teammateSetup'

export const takesTeamsTeammateSetup = (cloudFeatures: ReadonlySet<string>): boolean =>
  cloudFeatures.has(CONNECTOR_CLOUD_TEAMS_TEAMMATE_SETUP_FEATURE)

/** Beside `teams`: a bot's post in a channel there asks the bots it names. */
const CONNECTOR_CLOUD_TEAMS_BOTS_HEAR_BOTS_FEATURE = 'teams.botsHearBots'

/** False while nobody can say. */
export const botsHearBotsInTeams = (
  cloudFeatures: ReadonlySet<string> | null | undefined
): boolean => cloudFeatures?.has(CONNECTOR_CLOUD_TEAMS_BOTS_HEAR_BOTS_FEATURE) === true

/** A bot can be offered to somebody of the team, who takes it at a computer of theirs. */
export const CONNECTOR_CLOUD_BOT_OFFERS_FEATURE = 'bots.offers'

/** The cloud's Slack sign-in can be held to one person or workspace, and a bot's Slack state says
 *  `needsOwner`. */
export const CONNECTOR_CLOUD_SLACK_OWNER_SIGN_IN_FEATURE = 'slack.ownerSignIn'

/** Listed by a host that supports `orca discord read` and `--download` placeholder lines. */
export const CONNECTOR_DISCORD_READ_FEATURE = 'discord.read'

/** Listed by a host that has `orca teams read --download`, while the cloud lists Teams: a message then
 *  comes with the command that saves its picture. */
export const CONNECTOR_TEAMS_READ_FEATURE = 'teams.read'
// This machine keeps a file its bot offers until the person accepts, and sends it then (`file_wanted`).
export const CONNECTOR_FILES_OFFERED_FEATURE = 'files.offered'

/** Listed by a host that shows and answers a person's Request access from Teams, so its list of requests
 *  has them too. Said from the first hello where a bot is in Teams: a restart leaves none out. */
export const CONNECTOR_TEAMS_ACCESS_REQUESTS_FEATURE = 'access.requests.teams'

/** What a cloud must list before a thread of the source can be left. One that offers Teams at all
 *  can. */
const LEAVE_THREAD_CLOUD_FEATURES = {
  slack: CONNECTOR_CLOUD_MENTIONED_FEATURE,
  discord: CONNECTOR_CLOUD_DISCORD_LEAVE_THREAD_FEATURE,
  teams: CONNECTOR_CLOUD_TEAMS_FEATURE
}
export type LeaveThreadCloudSource = keyof typeof LEAVE_THREAD_CLOUD_FEATURES
export const isLeaveThreadCloudSource = (source: string): source is LeaveThreadCloudSource =>
  Object.hasOwn(LEAVE_THREAD_CLOUD_FEATURES, source)

/** Cloud feature flag required to leave the source's threads. */
export const leaveThreadCloudFeature = (source: LeaveThreadCloudSource): string =>
  LEAVE_THREAD_CLOUD_FEATURES[source]
