import { useState, useEffect, useCallback } from 'react'

function isInputFocused(): boolean {
  const el = document.activeElement
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
}

export function usePushToTalk(key: string = ' ') {
  const [isActive, setIsActive] = useState(false)
  const [activeKey, setActiveKey] = useState(key)

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isInputFocused()) return
      if (e.key === activeKey && !e.repeat) {
        e.preventDefault()
        setIsActive(true)
      }
    }

    const handleKeyUp = (e: KeyboardEvent) => {
      if (isInputFocused() && e.key === activeKey) return
      if (e.key === activeKey) {
        e.preventDefault()
        setIsActive(false)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)

    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
    }
  }, [activeKey])

  const setKey = useCallback((newKey: string) => {
    setActiveKey(newKey)
  }, [])

  return {
    isActive,
    setKey,
  }
}