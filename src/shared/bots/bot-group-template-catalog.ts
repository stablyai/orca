import type { BotGroupTemplate } from './bot-group-templates'

export const BOT_GROUP_TEMPLATES: readonly BotGroupTemplate[] = [
  {
    id: 'product',
    version: 1,
    name: 'Product team',
    line: 'Ship a scoped product change with planning, review, investigation, and release support.',
    category: 'product',
    members: [
      {
        key: 'spec-lead',
        botTemplateId: 'spec-drafts',
        defaultName: 'Spec lead',
        role: 'Turns the product discussion into a shared scope and decisions.',
        required: true,
        skills: ['spec-format']
      },
      {
        key: 'reviewer',
        botTemplateId: 'pr-review',
        defaultName: 'Code reviewer',
        role: 'Reviews pull requests and flags risky changes.',
        required: true,
        skills: ['pr-review-checklist']
      },
      {
        key: 'investigator',
        botTemplateId: 'bug-investigation',
        defaultName: 'Bug investigator',
        role: 'Reproduces bugs and finds where they start.',
        required: true,
        skills: ['bug-reproduction']
      },
      {
        key: 'release',
        botTemplateId: 'release',
        defaultName: 'Release manager',
        role: 'Keeps release blockers and readiness visible.',
        required: false,
        skills: ['release-readiness']
      }
    ],
    rooms: [
      {
        key: 'main',
        name: 'Product room',
        purpose: 'Plan the change and coordinate the team.'
      },
      {
        key: 'review',
        name: 'Review room',
        purpose: 'Discuss reviews, risks, and missing tests.'
      },
      {
        key: 'release',
        name: 'Release room',
        purpose: 'Track readiness and what is left before shipping.'
      }
    ],
    leadKey: 'spec-lead',
    folderHint: { name: 'Product team' }
  },
  {
    id: 'release',
    version: 1,
    name: 'Release team',
    line: 'Keep release readiness, CI failures, notes, and deploys in one room.',
    category: 'release',
    members: [
      {
        key: 'release-lead',
        botTemplateId: 'release',
        defaultName: 'Release lead',
        role: 'Owns the readiness list and calls out blockers.',
        required: true,
        skills: ['release-readiness']
      },
      {
        key: 'ci',
        botTemplateId: 'ci-failures',
        defaultName: 'CI triager',
        role: 'Separates flaky checks from real failures.',
        required: true,
        skills: ['ci-failure-triage']
      },
      {
        key: 'notes',
        botTemplateId: 'release-notes',
        defaultName: 'Notes writer',
        role: 'Drafts user-facing release notes.',
        required: false,
        skills: ['release-notes-style']
      },
      {
        key: 'deploy',
        botTemplateId: 'deploy-watch',
        defaultName: 'Deploy watcher',
        role: 'Summarizes deploys and flags failures.',
        required: true
      }
    ],
    rooms: [
      {
        key: 'main',
        name: 'Release room',
        purpose: 'Coordinate the release and its remaining work.'
      },
      {
        key: 'checks',
        name: 'Release checks',
        purpose: 'Work through failing and flaky checks.'
      },
      {
        key: 'alerts',
        name: 'Deploy alerts',
        purpose: 'Review deploy summaries and failures.'
      }
    ],
    leadKey: 'release-lead',
    folderHint: { name: 'Release team' }
  },
  {
    id: 'support',
    version: 1,
    name: 'Support team',
    line: 'Triage bug reports and feedback with a support lead, intake, and issue triage.',
    category: 'support',
    members: [
      {
        key: 'support-lead',
        botTemplateId: 'support',
        defaultName: 'Support lead',
        role: 'Keeps unanswered questions and their links in view.',
        required: true,
        skills: ['issue-triage']
      },
      {
        key: 'intake',
        botTemplateId: 'bug-intake',
        defaultName: 'Bug intake',
        role: 'Turns bug reports into clear, reproducible issue drafts.',
        required: true,
        skills: ['issue-triage']
      },
      {
        key: 'triage',
        botTemplateId: 'issue-triage',
        defaultName: 'Issue triager',
        role: 'Finds duplicates and asks for missing details.',
        skills: ['issue-triage']
      },
      {
        key: 'feedback',
        botTemplateId: 'feedback',
        defaultName: 'Feedback digest',
        role: 'Groups feedback into themes with counts and quotes.',
        required: false,
        skills: ['feedback-themes']
      }
    ],
    rooms: [
      {
        key: 'main',
        name: 'Support room',
        purpose: 'Coordinate questions, bugs, and follow-ups.'
      },
      {
        key: 'triage',
        name: 'Triage room',
        purpose: 'Review new reports and decide what to file.'
      },
      {
        key: 'feedback',
        name: 'Feedback room',
        purpose: 'Discuss recurring feedback themes.'
      }
    ],
    leadKey: 'support-lead',
    folderHint: { name: 'Support team' }
  },
  {
    id: 'personal',
    version: 1,
    name: 'Personal team',
    line: 'Keep daily follow-ups, standup notes, and meeting prep together.',
    category: 'personal',
    members: [
      {
        key: 'standup-lead',
        botTemplateId: 'standup',
        defaultName: 'Standup lead',
        role: 'Keeps yesterday’s work and today’s plan current.',
        required: true,
        skills: ['status-brief']
      },
      {
        key: 'followup',
        botTemplateId: 'followup',
        defaultName: 'Follow-up',
        role: 'Reminds you which replies you still owe.',
        required: true
      },
      {
        key: 'meeting-prep',
        botTemplateId: 'meeting-prep',
        defaultName: 'Meeting prep',
        role: 'Prepares the links and context for upcoming meetings.',
        required: false,
        skills: []
      }
    ],
    rooms: [
      {
        key: 'main',
        name: 'Today',
        purpose: 'Plan the day and decide what needs attention.'
      },
      {
        key: 'followups',
        name: 'Follow-ups',
        purpose: 'Work through owed replies and loose ends.'
      }
    ],
    leadKey: 'standup-lead',
    folderHint: { name: 'Personal team' }
  }
]
