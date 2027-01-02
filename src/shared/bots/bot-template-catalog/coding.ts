import type { BotTemplate } from '../create/bot-templates'

export const BOT_TEMPLATES_CODING: readonly BotTemplate[] = [
  {
    id: 'pr-review',
    category: 'coding',
    name: 'Pull request review',
    line: 'Reviews pull requests you’re asked to review and lists risky changes.',
    firstChat:
      'Asks which repos to cover, then reviews the open pull requests waiting on your review and posts its findings here, with file and line. It doesn’t comment on GitHub until you say it can.',
    mascot: 'B1',
    watches: 'Pull requests waiting on your review, in the repos you pick',
    does: 'Reviews each one and lists risky changes and missing tests, with file and line.',
    reports: 'Here, when a review is requested',
    connectors: ['github'],
    schedules: [],
    events: [
      {
        id: 'review-requested',
        name: 'When you’re asked to review a pull request: review it and post here',
        source: 'github',
        event: 'review_requested',
        prompt:
          'A pull request is waiting on my owner’s review. Review it with the pr-review-checklist skill and post the findings here, with file and line. Don’t comment on GitHub unless my owner said I can.'
      }
    ],
    skills: ['pr-review-checklist', 'run-discipline'],
    example: [
      '#4121: the retry counter is never reset, so a second outage stops retries.',
      'No test covers the new timeout path.'
    ]
  },
  {
    id: 'bug-investigation',
    category: 'coding',
    name: 'Bug investigation',
    line: 'Reproduces a reported bug and finds where it starts.',
    firstChat:
      'Give it a bug report or an issue link. It starts an agent in a new workspace that writes down how to reproduce it, then reports the cause. It writes a fix only after you agree.',
    mascot: 'H1',
    watches: 'Bug reports you hand it, and Linear issues assigned to you',
    does: 'Reproduces the bug in a new workspace, finds where it starts, and proposes a fix.',
    reports: 'Here, when it has a repro and a cause',
    connectors: ['github', 'linear'],
    schedules: [],
    events: [
      {
        id: 'linear-assigned',
        name: 'When a Linear issue is assigned to you: investigate it',
        source: 'linear',
        event: 'assigned',
        prompt:
          'A Linear issue was assigned to my owner. If it is a bug, reproduce it with the bug-reproduction skill in a new workspace and report the steps and the cause here. Don’t start a fix until my owner agrees.'
      }
    ],
    skills: ['bug-reproduction', 'run-discipline'],
    example: [
      'Reproduced ORC-640 on Windows: paste drops the last line when it has no newline.',
      'Cause: the paste end marker goes out before the final chunk. Start a fix?'
    ]
  },
  {
    id: 'dependency-updates',
    category: 'coding',
    name: 'Dependency updates',
    line: 'Checks for outdated and vulnerable packages and proposes upgrades.',
    firstChat:
      'Lists outdated and vulnerable packages in a repo you pick, most urgent first. After you agree, an agent opens one pull request per group.',
    mascot: 'M1',
    watches: 'Packages in the repos you pick',
    does: 'Lists advisories and outdated packages, most urgent first; upgrades one group per pull request once agreed.',
    reports: 'Here, Mondays at 9 AM',
    connectors: ['github'],
    schedules: [
      {
        id: 'weekly-check',
        when: 'Mondays at 9 AM',
        what: 'New advisories and major versions',
        rrule: '0 9 * * 1',
        prompt:
          'Check the repos my owner picked for new security advisories and new major versions since last week. List them here, most urgent first, grouped the way the dependency-upgrade skill says.'
      }
    ],
    events: [],
    skills: ['dependency-upgrade', 'run-discipline'],
    example: [
      '1 advisory: http-client 6.19 has a high-severity fix in 6.21.',
      '4 minor upgrades can go in one pull request.'
    ]
  },
  {
    id: 'unreviewed-work',
    category: 'coding',
    name: 'Unreviewed agent work',
    line: 'A daily list of finished agent work nobody has looked at yet.',
    firstChat:
      'Lists workspaces whose agent finished with changes you haven’t reviewed or turned into a pull request. Orca already tells you when an agent is waiting on you; this covers what’s done.',
    mascot: 'K2',
    watches: 'Your Orca workspaces',
    does: 'Lists workspaces whose agent finished with changes nobody reviewed or opened a pull request for.',
    reports: 'Here, weekdays at 9 AM',
    connectors: [],
    schedules: [
      {
        id: 'daily-list',
        when: 'Weekdays at 9 AM',
        what: 'Finished work waiting for review',
        rrule: '0 9 * * 1-5',
        prompt:
          'List my owner’s workspaces whose agent finished with changes that have no pull request and no review yet, with the size of each diff and when it finished. Judge folder workspaces by activity only.'
      }
    ],
    events: [],
    skills: ['run-discipline'],
    example: [
      'mobile-pairing finished yesterday with a 340-line diff, no pull request.',
      '2 more finished this week.'
    ]
  },
  {
    id: 'workspace-cleanup',
    category: 'coding',
    name: 'Workspace cleanup',
    line: 'Finds finished or abandoned workspaces and offers to remove them.',
    firstChat:
      'Lists workspaces whose pull request merged or that haven’t changed in two weeks, with any uncommitted changes. It removes only the ones you pick.',
    mascot: 'J1',
    watches: 'Your Orca workspaces and their pull requests',
    does: 'Lists workspaces that are done or abandoned, with uncommitted changes; removes only the ones you pick.',
    reports: 'Here, Fridays at 4 PM',
    connectors: ['github'],
    schedules: [
      {
        id: 'weekly-list',
        when: 'Fridays at 4 PM',
        what: 'Workspaces ready to remove',
        rrule: '0 16 * * 5',
        prompt:
          'List my owner’s workspaces that look done or abandoned, using the workspace-hygiene skill, with anything uncommitted or unpushed. Remove nothing until my owner picks.'
      }
    ],
    events: [],
    skills: ['workspace-hygiene', 'run-discipline'],
    example: [
      '6 workspaces are done: their pull requests merged this week.',
      '2 folders haven’t changed since Oct 20.'
    ]
  },
  {
    id: 'security-check',
    category: 'coding',
    name: 'Security check',
    line: 'Looks at merged changes for leaked secrets and risky code.',
    firstChat:
      'Reviews last week’s merged pull requests in a repo you pick and lists anything that needs a second look, with file and line.',
    mascot: 'N1',
    watches: 'Merged pull requests in the repos you pick',
    does: 'Checks them for leaked secrets, injection, missing auth and unsafe defaults.',
    reports: 'Here, Mondays at 9 AM and when a pull request merges',
    connectors: ['github'],
    schedules: [
      {
        id: 'weekly-review',
        when: 'Mondays at 9 AM',
        what: 'The week’s merged changes',
        rrule: '0 9 * * 1',
        prompt:
          'Review last week’s merged pull requests in the repos my owner picked with the security-checklist skill. List anything that needs a second look, with file and line, or say nothing was found.'
      }
    ],
    events: [
      {
        id: 'pr-merged',
        name: 'When a pull request merges: check it',
        source: 'github',
        event: 'pr_merged',
        prompt:
          'A pull request merged. Check it with the security-checklist skill and post anything that needs a second look here, with file and line. Stay quiet if nothing does.'
      }
    ],
    skills: ['security-checklist', 'run-discipline'],
    example: [
      '#4133 logs the full request headers, including the auth token.',
      'Nothing else this week.'
    ]
  },
  {
    id: 'agent-watch',
    category: 'coding',
    name: 'Agent watch',
    line: 'Checks your running agents and tells you which ones are stuck or looping.',
    firstChat:
      'Looks over the agents running in your workspaces and tells you which ones are stuck, looping or gone quiet, with the evidence and who can unstick each. Orca already tells you when an agent is waiting on you, and Unreviewed agent work covers what’s done; this covers the ones that aren’t moving. It stays quiet when everything is moving.',
    mascot: 'O1',
    watches: 'The agents running in your workspaces',
    does: 'Spots the ones that are stuck, looping or quiet, judged by each agent’s own pace.',
    reports: 'Here, only when an agent stops moving',
    connectors: [],
    schedules: [
      {
        id: 'agent-check',
        when: 'Weekdays, every 2 hours from 9 AM to 5 PM',
        what: 'Agents that stopped moving',
        rrule: '0 9-17/2 * * 1-5',
        prompt:
          'Check my owner’s running agents with the agent-status skill. Post the ones that stopped moving, worst first, with the evidence and who can unstick each. If every agent is moving, end quietly.'
      }
    ],
    events: [],
    skills: ['agent-status', 'run-discipline'],
    example: [
      'fix-login has repeated the same failing test run 4 times since 10:20.',
      'docs-sync has made no new output for 3 hours; it usually reports every few minutes.'
    ]
  },
  {
    id: 'completion-check',
    category: 'coding',
    name: 'Completion check',
    line: 'Checks whether a pull request really does what its spec asked, with evidence.',
    firstChat:
      'Asks which repos to cover, then checks pull requests ready for review against their spec or issue, one claim at a time, and posts a pass, block or can’t tell here with the evidence. It checks claims, not code style. It never checks work it wrote, and it doesn’t comment on GitHub until you say it can.',
    mascot: 'Q1',
    watches: 'Pull requests ready for review, in the repos you pick',
    does: 'Checks each claim and acceptance criterion against the code and tests, with evidence.',
    reports: 'Here, when a pull request is ready for review',
    connectors: ['github'],
    schedules: [],
    events: [
      {
        id: 'pr-opened',
        name: 'When a pull request is opened: check it against its spec and post here',
        source: 'github',
        event: 'pr_opened',
        prompt:
          'A pull request was opened or marked ready for review. If it’s still a draft, end quietly. Otherwise check it against its spec or issue with the claim-verification skill and post the verdict here, with the evidence for each claim. Don’t comment on GitHub unless my owner said I can.'
      },
      {
        id: 'pr-ready',
        name: 'When a draft pull request is ready for review: check it against its spec and post here',
        source: 'github',
        event: 'pr_ready',
        prompt:
          'A pull request was opened or marked ready for review. If it’s still a draft, end quietly. Otherwise check it against its spec or issue with the claim-verification skill and post the verdict here, with the evidence for each claim. Don’t comment on GitHub unless my owner said I can.'
      }
    ],
    skills: ['claim-verification', 'run-discipline'],
    example: [
      '#4210: AC-2 (retries stop after 3 tries) fails; the loop has no limit.',
      'AC-1 and AC-3 pass; the new tests cover both.'
    ]
  }
]
