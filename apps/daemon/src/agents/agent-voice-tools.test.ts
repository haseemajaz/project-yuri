import { describe, it, expect, vi } from 'vitest'
vi.mock('../brain/recall', () => ({ embedText: async () => null, gatherContext: async () => '' }))
const { ToolAgentImpl } = await import('./tool-agent')

describe('agent voice tools', () => {
  it('are Safe developer tools with the declared enums', () => {
    const agent = new ToolAgentImpl()
    for (const n of ['agent_action', 'confirm_agent_action', 'answer_agent_question']) {
      const t = agent.getRegistry().get(n)!
      expect(t.permissionTier).toBe('safe')
      expect(t.category).toBe('developer')
    }
    const decl = (n: string) => (agent.getToolDeclarations() as any[]).find((x) => x.name === n)
    expect(decl('agent_action').parameters.properties.action.enum).toEqual(['send', 'resume'])
    expect(decl('agent_action').parameters.properties.agent).toBeUndefined()
    expect(decl('agent_action').description).toMatch(/dispatch_subagent/)
    expect(decl('agent_action').parameters.required).toEqual(['action'])
    expect(decl('confirm_agent_action').parameters.properties.decision.enum).toEqual(['yes', 'no', 'send anyway'])
    expect(decl('answer_agent_question').parameters.required).toEqual(['answer'])
  })
  it('default to "That isn\'t available right now."', async () => {
    const agent = new ToolAgentImpl()
    for (const [n, a] of [['agent_action', { action: 'send' }], ['confirm_agent_action', { decision: 'yes' }], ['answer_agent_question', { answer: 'x' }]] as const) {
      expect((await agent.handleToolCall(n, a as any)).result).toBe("That isn't available right now.")
    }
  })
  it('route to the injected setters', async () => {
    const agent = new ToolAgentImpl()
    agent.setAgentAction((a) => `act ${a.action}`)
    agent.setConfirmAgentAction(async (d) => `conf ${d}`)
    agent.setAnswerAgentQuestion((t) => `ans ${t}`)
    expect((await agent.handleToolCall('agent_action', { action: 'resume', session: 'x' })).result).toBe('act resume')
    expect((await agent.handleToolCall('confirm_agent_action', { decision: 'no' })).result).toBe('conf no')
    expect((await agent.handleToolCall('answer_agent_question', { answer: 'blue' })).result).toBe('ans blue')
  })
})
