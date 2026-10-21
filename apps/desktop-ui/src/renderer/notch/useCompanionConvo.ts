import { useEffect, useReducer } from 'react'
import { useConnectionStore } from '../stores/connection'
import { useConversationStore } from '../stores/conversation'
import { addressedSpeech, convoReducer, INITIAL_CONVO } from './companion-state'

/**
 * The conversation signal from the notch window's own socket, fed through convoReducer:
 * the user's transcript growing = they are speaking; the daemon's thinking / speaking /
 * listening / idle state = hers. Voice on/off resets it.
 */
export function useCompanionConvo(voiceOn: boolean) {
  const [state, dispatch] = useReducer(convoReducer, INITIAL_CONVO)

  useEffect(() => { dispatch({ type: 'voice', on: voiceOn, now: Date.now() }) }, [voiceOn])

  useEffect(() => useConnectionStore.subscribe((s, prev) => {
    if (s.daemonState !== prev.daemonState) dispatch({ type: 'daemon', state: s.daemonState, now: Date.now() })
  }), [])

  // user_transcription deltas land in userTranscript. Only speech ADDRESSED to her counts
  // (engagement 'engaged'): overheard talk in the room must not open a bubble. Her thinking /
  // speaking states above still do, as they only happen for an addressed turn.
  useEffect(() => useConversationStore.subscribe((s, prev) => {
    if (addressedSpeech(prev, s)) dispatch({ type: 'user', now: Date.now() })
  }), [])

  return state
}
