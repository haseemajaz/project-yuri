import { describe, it, expect, vi } from 'vitest'
vi.mock('../brain/recall', () => ({ embedText: async () => null, gatherContext: async () => '' }))
const { ToolAgentImpl } = await import('./tool-agent')

describe('presentation tools (show_dashboard_modal & present_content)', () => {
  it('registers show_dashboard_modal with updated schema and ui category', () => {
    const agent = new ToolAgentImpl()
    const t = agent.getRegistry().get('show_dashboard_modal')!
    expect(t).toBeDefined()
    expect(t.permissionTier).toBe('safe')
    expect(t.category).toBe('ui')
    expect(t.parameters.content).toBeDefined()
    expect(t.parameters.title).toBeDefined()
    expect(t.parameters.type).toBeDefined()
  })

  it('registers present_content tool for rich files, images, PDFs and data', () => {
    const agent = new ToolAgentImpl()
    const t = agent.getRegistry().get('present_content')!
    expect(t).toBeDefined()
    expect(t.permissionTier).toBe('safe')
    expect(t.category).toBe('ui')
    expect(t.description).toContain('PDF')
    expect(t.parameters.content.required).toBe(true)
  })

  it('handles present_content call by returning dispatched to UI', async () => {
    const agent = new ToolAgentImpl()
    const res = await agent.handleToolCall('present_content', {
      title: 'Sales Report',
      content: '/path/to/report.pdf',
      type: 'pdf',
    })
    expect(res.success).toBe(true)
    expect(res.name).toBe('present_content')
    expect(res.result).toBe('Dispatched to UI')
  })
})
