import { describe, expect, it, vi } from 'vitest';

vi.mock('../brain/recall', () => ({ embedText: async () => null, gatherContext: async () => '' }));
const { ToolAgentImpl } = await import('./tool-agent');

describe('dispatch_subagent harness schema', () => {
  it('omits check by default and includes it when harness is enabled', () => {
    const agent = new ToolAgentImpl();
    const declaration = () => agent.getToolDeclarations().find((tool) => tool.name === 'dispatch_subagent')!;
    expect((declaration().parameters as any).properties).not.toHaveProperty('check');
    agent.setHarnessEnabledFn(() => true);
    expect((declaration().parameters as any).properties).toHaveProperty('check');
  });

  it('dispatch_subagent has an optional specialist string, not an enum', () => {
    const agent = new ToolAgentImpl();
    const parameter = agent.getRegistry().get('dispatch_subagent')!.parameters.specialist;
    expect(parameter).toMatchObject({ type: 'string', required: false });
    expect(parameter).not.toHaveProperty('enum');
  });
});
