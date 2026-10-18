import { create } from 'zustand'

export interface MCPToolInfo {
  name: string
  description?: string
}

export interface MCPServerInfo {
  name: string
  transport: string
  status: 'disconnected' | 'connecting' | 'connected' | 'error'
  tools: MCPToolInfo[]
  error?: string
}

interface MCPServersState {
  servers: MCPServerInfo[]
  setServers: (servers: MCPServerInfo[]) => void
  updateServer: (name: string, updates: Partial<MCPServerInfo>) => void
  removeServer: (name: string) => void
}

export const useMCPServersStore = create<MCPServersState>((set) => ({
  servers: [],
  setServers: (servers) => set({ servers }),
  updateServer: (name, updates) => set((s) => ({
    servers: s.servers.map((sv) => sv.name === name ? { ...sv, ...updates } : sv),
  })),
  removeServer: (name) => set((s) => ({
    servers: s.servers.filter((sv) => sv.name !== name),
  })),
}))
