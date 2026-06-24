import type { BaseMessage, AnyMessage } from './messages';

export interface AgentEvent {
  type: string;
  source: string;
  payload: unknown;
  timestamp: number;
}

export interface VoiceAgentEvent extends AgentEvent {
  source: 'voice-agent';
  type: 'audio:input' | 'audio:output' | 'text:output' | 'state:change' | 'error';
}

export interface MemoryAgentEvent extends AgentEvent {
  source: 'memory-agent';
  type: 'turn:added' | 'turn:retrieved' | 'cleared';
}

export interface ToolAgentEvent extends AgentEvent {
  source: 'tool-agent';
  type: 'tool:called' | 'tool:completed' | 'tool:failed';
}

export interface PlanningAgentEvent extends AgentEvent {
  source: 'planning-agent';
  type: 'plan:created' | 'plan:updated' | 'step:completed';
}

export interface VisionAgentEvent extends AgentEvent {
  source: 'vision-agent';
  type: 'context:captured' | 'context:analyzed';
}

export type AnyAgentEvent =
  | VoiceAgentEvent
  | MemoryAgentEvent
  | ToolAgentEvent
  | PlanningAgentEvent
  | VisionAgentEvent;

export enum AgentState {
  Uninitialized = 'uninitialized',
  Initializing = 'initializing',
  Ready = 'ready',
  Processing = 'processing',
  Error = 'error',
  Shutdown = 'shutdown',
}

export interface OrchestratorEvent {
  type: 'agent:registered' | 'agent:unregistered' | 'message:routed' | 'error';
  agentName?: string;
  message?: AnyMessage;
  error?: Error;
}

export type { BaseMessage, AnyMessage } from './messages';