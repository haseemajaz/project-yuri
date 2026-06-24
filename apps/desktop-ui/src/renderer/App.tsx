import { useState, useEffect } from 'react'
import YuriInterface from './components/YuriInterface'
import MiniYuriInterface from './components/MiniYuriInterface'

export default function App() {
  const [isMini, setIsMini] = useState(window.location.hash === '#/mini')

  useEffect(() => {
    const handleHashChange = () => {
      setIsMini(window.location.hash === '#/mini')
    }
    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [])

  if (isMini) {
    return <MiniYuriInterface />
  }

  return <YuriInterface />
}
