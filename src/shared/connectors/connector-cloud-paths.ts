// The connector's routes on Orca Cloud (mirror of cloud/packages/connector-contract).
// Every route is POST except hello (PUT), a bot's Slack state and members (GET) and the DELETEs, and
// takes `Authorization: Bearer <connector token>`.
export const CONNECTOR_PATHS = {
  hello: '/v1/connector/hello',
  poll: '/v1/connector/poll',
  acks: '/v1/connector/acks',
  events: '/v1/connector/events',
  replies: '/v1/connector/replies',
  // POST host-only sync of a bot item's Slack question card cycle (connector-item-ask-contract.ts).
  itemAsks: '/v1/connector/item-asks',
  // DELETE `${slackGrants}/<team id>` forgets one.
  slackGrants: '/v1/connector/slack/grants',
  // `${bots}/<bot id>/slack`: GET its state, DELETE its install; POST `…/apps`; GET `…/members?q=` (`&includeBots=1` adds other Orca bots).
  // POST `${bots}/<bot id>/posts` posts as the bot; POST `…/linear/comments` comments on an issue.
  // `${bots}/<bot id>/shares/<share id>`: PUT `…/offer`; PUT and DELETE `…/devices/<device id>`.
  // `${bots}/<bot id>/teams`: GET its state in each company; POST `…/setup`; DELETE `…/<company id>`.
  bots: '/v1/connector/bots',
  // PUT one page of this machine's bots, to a cloud listing `bots.pages`; its hello names them all.
  botPages: '/v1/connector/bot-pages',
  // POST `${linear}/connect` and `…/connect/redeem` (connect-messages in the cloud contract);
  // GET `…/state`;
  // DELETE `…/workspaces/<id>` unlinks; GET `…/workspaces/<id>/members?q=`; PUT `…/default-bot`.
  linear: '/v1/connector/linear',
  // GET `${github}/state`; POST `…/connect` and `…/connect/redeem` (as for Linear);
  // DELETE `…/link` unlinks; PUT `…/default-bot`; GET `…/users?q=<username>` finds a GitHub user.
  github: '/v1/connector/github',
  // POST `${slack}/connect` and `…/connect/redeem`: Sign in with Slack links the person there.
  slack: '/v1/connector/slack',
  // POST `${discord}/connect` and `…/connect/redeem` link a Discord account; POST `…/install`
  // starts a server install; GET `…/state` and `…/guilds`; POST `…/guilds/<id>/join`;
  // PUT `…/default-bot` and `…/guilds/<id>/default-bot`; GET `…/guilds/<id>/people?q=`;
  // DELETE `…/guilds/<id>` disconnects.
  discord: '/v1/connector/discord',
  // POST `${teams}/connect/redeem` ends the trip of a bot's `…/teams/setup`, which starts the making.
  teams: '/v1/connector/teams',
  // GET lists pending access requests; POST `…/redeem` {v:1, token} opens one from
  // orca://bot/access-request?t=<token>; POST `…/<request id>/decision` {v:1, decision} closes one.
  accessRequests: '/v1/connector/access-requests',
  // GET lists the account's linked Slack, GitHub and Linear people; DELETE `…/<source>/<workspace id>/<user id>`.
  links: '/v1/connector/links',
  // GET `${shares}/mine`; POST `…/<share id>/accept`; POST and GET `…/<share id>/messages` (share-messages.ts).
  shares: '/v1/shares',
  // The account's computers, for its signed-in phones (connector-computer-contract.ts).
  computers: '/v1/computers'
} as const
