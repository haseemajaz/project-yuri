/** Plays a short ascending "wake up" chime. Shared by the wake-word trigger. */
export function playWakeUpChime() {
  try {
    const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)()
    const osc = audioCtx.createOscillator()
    const gain = audioCtx.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(523.25, audioCtx.currentTime)
    osc.frequency.setValueAtTime(659.25, audioCtx.currentTime + 0.12)
    osc.frequency.setValueAtTime(783.99, audioCtx.currentTime + 0.24)
    osc.frequency.exponentialRampToValueAtTime(1046.5, audioCtx.currentTime + 0.36)
    gain.gain.setValueAtTime(0.001, audioCtx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.18, audioCtx.currentTime + 0.1)
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.5)
    osc.connect(gain)
    gain.connect(audioCtx.destination)
    osc.start()
    osc.stop(audioCtx.currentTime + 0.52)
  } catch {}
}
