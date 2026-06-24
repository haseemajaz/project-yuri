export interface BaseMessage {
  id: string;
  type: string;
  timestamp: number;
}

export interface AudioStartMessage extends BaseMessage {
  type: 'audio:start';
}

export interface AudioChunkMessage extends BaseMessage {
  type: 'audio:chunk';
  audio: ArrayBuffer;
}

export interface AudioStopMessage extends BaseMessage {
  type: 'audio:stop';
}

export interface TextSendMessage extends BaseMessage {
  type: 'text:send';
  content: string;
}

export interface ActionCancelMessage extends BaseMessage {
  type: 'action:cancel';
}

export type UIToDaemonMessage =
  | AudioStartMessage
  | AudioChunkMessage
  | AudioStopMessage
  | TextSendMessage
  | ActionCancelMessage;

export interface ResponseAudioMessage extends BaseMessage {
  type: 'response:audio';
  audio: ArrayBuffer;
}

export interface ResponseTextMessage extends BaseMessage {
  type: 'response:text';
  content: string;
  partial: boolean;
}

export interface StatusUpdateMessage extends BaseMessage {
  type: 'status:update';
  state: 'idle' | 'listening' | 'thinking' | 'speaking';
}

export interface ErrorMessage extends BaseMessage {
  type: 'error';
  code: string;
  message: string;
}

export type DaemonToUIMessage =
  | ResponseAudioMessage
  | ResponseTextMessage
  | StatusUpdateMessage
  | ErrorMessage;

export type AnyMessage = UIToDaemonMessage | DaemonToUIMessage;

export function isBinaryMessage(message: AnyMessage): boolean {
  return message.type === 'audio:chunk' || message.type === 'response:audio';
}

export function createMessage<T extends BaseMessage>(type: T['type'], payload: Omit<T, 'id' | 'type' | 'timestamp'>): T {
  const crypto = globalThis.crypto || (typeof self !== 'undefined' ? self.crypto : undefined);
  return {
    ...payload,
    id: crypto?.randomUUID?.() ?? Math.random().toString(36).substring(2, 15),
    type,
    timestamp: Date.now(),
  } as T;
}