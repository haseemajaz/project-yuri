import { MCPServersWidget, ToolInvocationsWidget, PlanWidget } from './intelligence'
import type { ToolCallLog } from '../../stores/tools'
import type { MCPServerInfo } from '../../stores/mcp-servers'

interface IntelligencePanelProps {
  servers: MCPServerInfo[]
  logs: ToolCallLog[]
  mcpRefreshServers: boolean
  onMcpReload: () => void
  show: boolean
}

export default function IntelligencePanel({
  servers,
  logs,
  mcpRefreshServers,
  onMcpReload,
  show,
}: IntelligencePanelProps) {
  return (
    <section className={`lg:col-span-3 flex flex-col gap-4 h-full overflow-hidden ${show ? 'flex' : 'hidden lg:flex'}`}>
      <PlanWidget />
      <MCPServersWidget
        servers={servers}
        mcpRefreshServers={mcpRefreshServers}
        onReload={onMcpReload}
      />
      <ToolInvocationsWidget logs={logs} />
    </section>
  )
}