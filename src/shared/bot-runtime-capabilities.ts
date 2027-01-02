import { isBotChatSharingReleased } from './bots/sharing/bot-chat-sharing-release'
import { isBotLevelsReleased } from './bots/sharing/bot-levels-release'

// Host serves bots to phones: the bot and automation routes, bots.activity and a phone's bots.update. Older hosts lack it, so the page keeps plain folder rows.
export const BOTS_MOBILE_RUNTIME_CAPABILITY = 'bots.mobile.v1' as const

// Host lets a phone create a bot (bots.create); an older host keeps creating on the desktop only.
export const BOTS_CREATE_RUNTIME_CAPABILITY = 'bots.create.v1' as const

export const BOTS_GROUPS_RUNTIME_CAPABILITY = 'bots.groups.v1' as const

// Host signs a bot in to its apps for any device (bots.tools.signIn.*); an older host has no way to from a phone or paired desktop.
export const BOTS_TOOLS_OWNED_SIGN_IN_RUNTIME_CAPABILITY = 'bots.tools.owned-sign-in.v1' as const

// Host sets up its bots' Slack, Linear and GitHub for any paired client (bots.slack/linear/github/connect.*); an older host only from its own window.
export const BOTS_CONNECTORS_RUNTIME_CAPABILITY = 'bots.connectors.v1' as const

export const BOTS_SLACK_SCOPED_REMOVE_RUNTIME_CAPABILITY = 'bots.slack.scoped-remove.v1' as const

// Host creates bots from built-in template packages (bots.create fromTemplate); an older host knows only the
// five seed-only templates, and its enum rejects any other templateId.
export const BOTS_TEMPLATES_RUNTIME_CAPABILITY = 'bots.templates.v2' as const

// Host reads `[Bot: …](bot-chat:<bot>/<chat>)` and tells the agent that chat's `--chat`; an older host
// ignores the link, so a client offers chat picks only where this is advertised.
export const BOTS_CHAT_MENTIONS_RUNTIME_CAPABILITY = 'bots.chat-mentions.v1' as const

// Host checks linked-chat authority at open commit; the served phone page selects the exact item.
export const BOTS_SESSION_LINKS_RUNTIME_CAPABILITY = 'bots.session-links.v1' as const

// Host takes `clientWriteId` on bots.tools.add and mcpServers.add and keeps the answer for a client that lost
// the reply. An older host refuses the field.
export const TOOL_ADD_WRITE_ID_RUNTIME_CAPABILITY = 'tools.add-write-id.v1' as const

// Host serves a bot's items to phones (bots.items.owner.* routed for them, Needs you counts on bots.list);
// an older host refuses a phone's item calls, so the phone keeps its bot sheet without Items.
export const BOTS_ITEMS_RUNTIME_CAPABILITY = 'bots.items.v1' as const

// Host takes chat attachments on the owner's item comments (bots.items.owner.comment `images`, store
// `@path`s in text) and mails images to the item's chat; an older host takes text only.
export const BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY =
  'bots.item-comment-attachments.v1' as const

// Item uploads can start independently of the lifetime of the conversation that filed the item.
export const BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY =
  'bots.item-attachment-staging.v1' as const

// Host dedupes the owner's item comments by `requestId` (bots.items.owner.comment): a repeat returns the
// comment already made. An older host refuses the field, so a client sends it only where advertised.
export const BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY =
  'bots.item-comment-request-id.v1' as const

// Host takes `questionId` on the owner's item comments (bots.items.owner.comment) and refuses a comment
// aimed at a question the agent has since replaced. An older host refuses the field.
export const BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY =
  'bots.item-comment-question-id.v1' as const

// Host takes `plain` on the owner's item comments (bots.items.owner.comment): a comment that answers no
// question, even while the agent waits on one. An older host refuses the field.
export const BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY = 'bots.item-comment-plain.v1' as const

// Host takes `skills` on the owner's item comments (bots.items.owner.comment) and names each skill's
// file in the comment's mail. An older host refuses the field.
export const BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY = 'bots.item-comment-skills.v1' as const

// Host takes `skipped` on the owner's item comments (bots.items.owner.comment): an answer sent with the
// ask's other questions skipped, which closes them and names them in the mail. An older host refuses the field.
export const BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY = 'bots.item-comment-skipped.v1' as const

// Host stores a picture's background color (bots.update and bots.create `avatarColor`); an older host's strict
// update refuses the field, so clients offer the colors only where this is advertised.
export const BOTS_AVATAR_COLOR_RUNTIME_CAPABILITY = 'bots.avatar-color.v1' as const

// Host stores what a picture wears (bots.update and bots.create `avatarOutfit`); offered only where advertised, as colors are.
export const BOTS_AVATAR_OUTFIT_RUNTIME_CAPABILITY = 'bots.avatar-outfit.v1' as const

// Host keeps a window's drawing of a mascot's look as the bot's Slack icon (bots.avatar.slackIcon.wanted, .upload);
// an older host sends Slack the plain mascot, so a window draws one only where this is advertised.
export const BOTS_SLACK_ICON_RUNTIME_CAPABILITY = 'bots.slack-icon.v1' as const

// Host takes chat image attachments on group room posts (bots.groups.send `images`, store `@path`s in text)
// and delivers them as image blocks to addressed members; an older host takes text only.
export const BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY = 'bots.group-attachments.v1' as const

// Host compacts the members a group post's `/compact` reaches (bots.groups.send); an older host sends it to
// them as words, a paid reply that shrinks nothing, so a client refuses it there.
export const BOTS_GROUP_COMPACT_RUNTIME_CAPABILITY = 'bots.group-compact.v1' as const

// Host reaches a name closed by emphasis, a possessive or dots (`**@Alice**`, `@Alice's`); an older host sends
// that post to the room's default, so a draft shows the default unless this is advertised.
export const BOTS_GROUP_MENTION_PUNCTUATION_RUNTIME_CAPABILITY =
  'bots.group-mention-punctuation.v1' as const

// Host keeps each bot's Home pinned first in what it serves and refuses clients' side-chat pins; an older
// host leaves pins to each client, so a client shows the Home rule only where this is advertised.
export const BOTS_HOME_PIN_RUNTIME_CAPABILITY = 'bots.home-pin.v1' as const

// Read only alongside v1: a `layout.apply` pin or unpin on a bot's page keeps its Home first, so clients may
// pin side chats there. `session.tabs.setTabProps` still refuses them on v2 hosts; an older host can put a pin ahead of Home.
export const BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY = 'bots.home-pin.v2' as const

// Read only alongside v1: `session.tabs.setTabProps` pins and unpins a bot's main-owned side chats while
// keeping Home first, so web and other session.tabs clients can pin side chats too.
export const BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY = 'bots.home-pin.v3' as const

// Host has the Waiting item status (bots.items.owner.status `waiting` with `note`), and clients send it
// too: a host shows Waiting only to a client that reads it, and as In progress to one that doesn't.
export const BOTS_ITEM_WAITING_CAPABILITY = 'bots.item-waiting.v1' as const

/** This client can display Needs you items after the age cutoff. */
export const BOTS_PERSISTENT_NEEDS_YOU_CAPABILITY = 'bots.persistent-needs-you.v1' as const

// Clients send this when they draw an item's `wait_ended` events; an older client draws an unknown event
// as a blank line, so the host leaves those events out of its reads.
export const ITEM_WAIT_ENDED_CAPABILITY = 'items.wait-ended.v1' as const

// Clients send this when they render Discord, Telegram, Lark and iMessage chat origins; an older
// desktop client crashes on unknown origins, so the host sends those chats as `side` without it.
export const BOTS_CHAT_TREE_CONNECTOR_ORIGINS_CAPABILITY =
  'bots.chat-tree-connector-origins.v1' as const

// Host cancels an item for the owner with no reason (bots.items.owner.status `canceled`); an older host
// refuses one, so a client sends it a plain reason (botItemStatusFields).
export const BOTS_ITEM_CANCEL_NO_REASON_CAPABILITY = 'bots.item-cancel-no-reason.v1' as const

// Host bumps a bot's `avatarRevision` on every picture, color or outfit write and refuses a bots.avatar.upload whose
// `expectedAvatarRevision` no longer matches; an older host drops the field, so a client uploads a picture
// on its own (one generated while the picker was closed) only where this is advertised.
export const BOTS_AVATAR_REVISION_RUNTIME_CAPABILITY = 'bots.avatar-revision.v3' as const

/** Takes who does code work and where questions go, per bot (bots.update) and as the host's default
 *  (settings.update); an older host refuses both. */
export const BOTS_WORK_CHOICES_RUNTIME_CAPABILITY = 'bots.work-choices.v1' as const

// Host lets a phone change who Slack replies post as (bots.slack.setPostAs); an older host refuses it, so the
// phone keeps the read-only row.
export const BOTS_SLACK_POST_AS_RUNTIME_CAPABILITY = 'bots.slack-post-as.v1' as const

// Host lets a phone find people for Telegram, Discord and Feishu/Lark's Who can ask and read its iMessage link;
// an older host refuses those calls, so the phone only lists and removes who is already there.
export const BOTS_CHAT_APP_PEOPLE_RUNTIME_CAPABILITY = 'bots.chat-app-people.v1' as const

// Host lets a phone find people for Microsoft Teams' Who can ask (bots.teams.people); an older host refuses
// it, so the phone only lists and removes who is already there.
export const BOTS_TEAMS_PEOPLE_RUNTIME_CAPABILITY = 'bots.teams-people.v1' as const

// Host lets a phone run Google's sign-in (google.signIn.start/wait/cancel), its page in Orca's browser there;
// an older host refuses those calls, so the phone hands that step to the computer.
export const BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY = 'bots.google-phone-sign-in.v1' as const

// Host lets a teammate's Orca that advertises it work in a shared agent's workspaces (its home and its
// workers' worktrees), each list scoped to them; an older host, or a teammate's older Orca, keeps chats and files.
export const BOTS_SHARE_WORKSPACES_CAPABILITY = 'bots.share-workspaces.v1' as const

// Host lets a workspace teammate's connection act in another teammate's workspace of the shared agent,
// as the owner's window does (`teammateView` on its device-key auth); an older host refuses that auth.
export const BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY = 'bots.share-teammate-views.v1' as const

// Host lets a workspace teammate's connection act in the owner's own workspace of the shared agent
// (`teammateView` naming the owner); an older host refuses that view.
export const BOTS_SHARE_OWNER_VIEW_CAPABILITY = 'bots.share-owner-view.v1' as const

// Host lets a teammate add, sign in to and remove the shared agent's connectors as its owner does; an
// older host refuses those calls, so a teammate's Orca shows its connectors read-only there.
export const BOTS_SHARE_CONNECTOR_ACTIONS_CAPABILITY = 'bots.share-connector-actions.v1' as const

// Host lets a teammate with full access change the shared agent's settings and lists them to them; on an
// older host a teammate's Orca keeps them closed.
export const BOTS_SHARE_SETTINGS_CAPABILITY = 'bots.share-settings.v1' as const

// Host lets them change its project and the projects it loads skills from too; on an older host their Orca
// shows neither.
export const BOTS_SHARE_PROJECTS_CAPABILITY = 'bots.share-projects.v1' as const

// Host has `bots.teamShares.setLevel`, and adds new people as Members; on an older host its owner's Orca
// offers no levels.
export const BOTS_SHARE_LEVELS_CAPABILITY = 'bots.share-levels.v1' as const

// Host has `bots.chats.share`: a person shares one of their chats with others who have the bot; on an
// older host no chat offers it. Exported for the app's window, which comes next.
export const BOTS_CHAT_SHARE_CAPABILITY = 'bots.chat-share.v1' as const

// Host has `bots.connection.set`: a teammate takes the shared agent off one Linear workspace, GitHub org or
// Discord server, or puts it back in an org; on an older host a teammate sees no Remove or Add back.
export const BOTS_SHARE_CONNECTION_SET_CAPABILITY = 'bots.share-connection-set.v1' as const

// Host makes a scan code that a Lark account outside mainland China can use; one from an older host is
// expired at once, so only manual setup is offered there.
export const BOTS_LARK_ACCOUNT_SCAN_RUNTIME_CAPABILITY = 'bots.lark-account-scan.v1' as const

// Host takes `serverAddress` on bots.lark.connectManual; an older host drops it and would send the app
// secret to the public server, so the field is not offered there.
export const BOTS_LARK_SERVER_ADDRESS_RUNTIME_CAPABILITY = 'bots.lark-server-address.v1' as const

// Host stores per-app Feishu/Lark group-topic mention requirement (`bots.update` `larkTopicMention`);
// an older host's strict update refuses the field, so clients show the toggle only where advertised.
export const BOTS_LARK_TOPIC_MENTION_RUNTIME_CAPABILITY = 'bots.lark-topic-mention.v1' as const

// Host lets the owner's own paired device act in a teammate's workspace of a shared agent, as the
// owner's window there does (`teammateView` with `botId` on its auth); an older host refuses that auth.
export const BOTS_SHARE_PAIRED_OWNER_VIEWS_CAPABILITY = 'bots.share-paired-owner-views.v1' as const

// Host lets a phone finish a sign-in in its own browser when nothing can show the page: Linear's and GitHub's
// trip ends at "Open Orca" (bots.connect.start `returnTo`), and Google's address is pasted (google.finishSignIn).
export const CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY =
  'connectors.sign-in-on-phone.v1' as const

// Host serves bots.offer.answer: an offer card's answers reach the bot as queued card answers, never
// steering its running turn. An older host only takes them typed.
export const BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY = 'bots.offer-answer.v1' as const

// Host takes `agent` on bots.createOffer and puts it on the card; an older host drops it, and the card
// would make the bot on its proposer's agent, so the CLI sends it only where this is advertised.
export const BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY = 'bots.create-offer-agent.v1' as const
export const BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY = 'bots.create-offer-launch.v1' as const

// Older proposers drop `on` and would show a local offer.
export const BOTS_CREATE_OFFER_DESTINATION_RUNTIME_CAPABILITY =
  'bots.create-offer-destination.v1' as const
export const BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY = 'bots.remote-offer-accept.v1' as const

// Host supports reassigning bot items to another bot or to the owner (bots.items.reassign / bots.items.owner.reassign).
export const BOTS_ITEM_REASSIGN_CAPABILITY = 'bots.item-reassign.v1' as const

// Host takes `prune` on Activity's item marks (bots.items.owner.mark) and drops only what its own items say no
// longer decides anything. An older host ignores the field, so a client sends it only where advertised.
export const BOTS_ITEM_MARK_PRUNE_RUNTIME_CAPABILITY = 'bots.item-mark-prune.v1' as const

// Host takes `clearedThrough` on Activity's item marks (bots.items.owner.mark): one clear of every item through an
// event, kept per person as `itemsCleared`. An older host drops the field, so a client sends it only where advertised.
export const BOTS_ITEM_CLEAR_CURSOR_RUNTIME_CAPABILITY = 'bots.item-clear-cursor.v1' as const

// Host accepts `projectId` on `bots.create` and remote offer creation (`bots.offer.reserve`/`bots.offer.create`).
export const BOTS_PROJECT_BINDING_RUNTIME_CAPABILITY = 'bots.project-binding.v1' as const

// Host stores a custom Memory upkeep start time (`bots.update` `tidyUp.at`); an older host strips it,
// so clients enable the time picker only where this is advertised.
export const BOTS_TIDY_UP_TIME_RUNTIME_CAPABILITY = 'bots.tidy-up-time.v1' as const

// Host's phone page picks a bot in the form behind Home's +; an older host's form has no bots, so there + lists them itself.
export const BOTS_IN_LAUNCHER_RUNTIME_CAPABILITY = 'bots.in-launcher.v1' as const

export const BOT_RUNTIME_CAPABILITIES = [
  BOTS_GROUPS_RUNTIME_CAPABILITY,
  BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY,
  BOTS_GROUP_COMPACT_RUNTIME_CAPABILITY,
  BOTS_GROUP_MENTION_PUNCTUATION_RUNTIME_CAPABILITY,
  BOTS_MOBILE_RUNTIME_CAPABILITY,
  BOTS_SLACK_ICON_RUNTIME_CAPABILITY,
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_TOOLS_OWNED_SIGN_IN_RUNTIME_CAPABILITY,
  TOOL_ADD_WRITE_ID_RUNTIME_CAPABILITY,
  BOTS_CONNECTORS_RUNTIME_CAPABILITY,
  BOTS_SLACK_SCOPED_REMOVE_RUNTIME_CAPABILITY,
  BOTS_TEMPLATES_RUNTIME_CAPABILITY,
  BOTS_CHAT_MENTIONS_RUNTIME_CAPABILITY,
  BOTS_ITEMS_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY,
  BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_REQUEST_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_QUESTION_ID_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_PLAIN_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKILLS_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY,
  BOTS_SESSION_LINKS_RUNTIME_CAPABILITY,
  BOTS_AVATAR_COLOR_RUNTIME_CAPABILITY,
  BOTS_AVATAR_OUTFIT_RUNTIME_CAPABILITY,
  BOTS_SLACK_POST_AS_RUNTIME_CAPABILITY,
  BOTS_CHAT_APP_PEOPLE_RUNTIME_CAPABILITY,
  BOTS_TEAMS_PEOPLE_RUNTIME_CAPABILITY,
  BOTS_HOME_PIN_RUNTIME_CAPABILITY,
  BOTS_HOME_PIN_SIDE_CHATS_RUNTIME_CAPABILITY,
  BOTS_HOME_PIN_SESSION_TABS_SIDE_CHATS_RUNTIME_CAPABILITY,
  BOTS_ITEM_WAITING_CAPABILITY,
  BOTS_ITEM_REASSIGN_CAPABILITY,
  BOTS_ITEM_CANCEL_NO_REASON_CAPABILITY,
  BOTS_AVATAR_REVISION_RUNTIME_CAPABILITY,
  BOTS_WORK_CHOICES_RUNTIME_CAPABILITY,
  BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY,
  BOTS_SHARE_WORKSPACES_CAPABILITY,
  BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY,
  BOTS_SHARE_OWNER_VIEW_CAPABILITY,
  ...(isBotChatSharingReleased() ? ([BOTS_CHAT_SHARE_CAPABILITY] as const) : []),
  BOTS_SHARE_PAIRED_OWNER_VIEWS_CAPABILITY,
  BOTS_SHARE_CONNECTOR_ACTIONS_CAPABILITY,
  BOTS_SHARE_CONNECTION_SET_CAPABILITY,
  ...(isBotLevelsReleased()
    ? ([
        BOTS_SHARE_SETTINGS_CAPABILITY,
        BOTS_SHARE_PROJECTS_CAPABILITY,
        BOTS_SHARE_LEVELS_CAPABILITY
      ] as const)
    : []),
  BOTS_LARK_ACCOUNT_SCAN_RUNTIME_CAPABILITY,
  BOTS_LARK_SERVER_ADDRESS_RUNTIME_CAPABILITY,
  BOTS_LARK_TOPIC_MENTION_RUNTIME_CAPABILITY,
  BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY,
  CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_AGENT_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_LAUNCH_RUNTIME_CAPABILITY,
  BOTS_CREATE_OFFER_DESTINATION_RUNTIME_CAPABILITY,
  BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY,
  BOTS_ITEM_MARK_PRUNE_RUNTIME_CAPABILITY,
  BOTS_ITEM_CLEAR_CURSOR_RUNTIME_CAPABILITY,
  BOTS_PROJECT_BINDING_RUNTIME_CAPABILITY,
  BOTS_TIDY_UP_TIME_RUNTIME_CAPABILITY,
  BOTS_IN_LAUNCHER_RUNTIME_CAPABILITY
] as const
