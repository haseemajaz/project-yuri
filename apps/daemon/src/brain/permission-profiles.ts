// apps/daemon/src/brain/permission-profiles.ts
//
// Explicit per-session permission rules Yuri puts on every opencode v2 session.
// Rules are last-match-wins, so YURI_MCP_ALLOW goes last in every profile: a broad
// `ask` earlier in the list must never re-ask for the hub's own tools.
import { YURI_MCP_ALLOW } from './brain-config'

export type ProfileName = 'readonly' | 'default' | 'routine-allow' | 'summary'

export interface PermissionRule {
  action: string
  resource: string
  effect: 'allow' | 'ask' | 'deny'
}

// v1 parity (ruling 29): v1 thinks ran on the user's default agent and read-only routines on v1
// `plan`, where MCP and plugin tools were allowed without asking. So the base allows everything and
// only names what a read-only session must not do unasked: edits, writes and subagents (`E`), shell,
// leaving the project, and reading .env files. Everything an explicit allow used to list (read, glob,
// grep, question, skill, web*) is already covered by `* * allow`.
// `subagent` is denied in readonly because a v2 subagent runs with its own permissions,
// not a subset of the parent's, so allowing it would sidestep the edit/shell rules.
const readonlyBase = (E: 'deny' | 'ask'): PermissionRule[] => [
  { action: '*', resource: '*', effect: 'allow' },
  { action: 'edit', resource: '*', effect: E },
  { action: 'write', resource: '*', effect: E },
  { action: 'subagent', resource: '*', effect: E },
  { action: 'shell', resource: '*', effect: 'ask' },
  { action: 'external_directory', resource: '*', effect: 'ask' },
  { action: 'read', resource: '*.env*', effect: 'ask' },
  ...YURI_MCP_ALLOW,
]

export function profileRules(p: ProfileName): PermissionRule[] {
  switch (p) {
    case 'readonly':
      return readonlyBase('deny')
    // Allow mode: edits still ask; the routine auto-approver answers them (once), never a blanket allow.
    case 'routine-allow':
      return readonlyBase('ask')
    // A roll-up of day summaries reads only its prompt. Every tool is denied, YURI_MCP_ALLOW
    // included (it is not appended), so it can neither act nor put an approval card on screen.
    case 'summary':
      return [{ action: '*', resource: '*', effect: 'deny' }]
    case 'default':
      return [
        { action: 'external_directory', resource: '*', effect: 'ask' },
        { action: 'read', resource: '*.env*', effect: 'ask' },
        ...YURI_MCP_ALLOW,
      ]
  }
}
