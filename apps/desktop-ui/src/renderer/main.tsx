import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import { useShowcaseStore } from './stores/showcase'

if (typeof window !== 'undefined') {
  ;(window as any).showcase = {
    open: (title: string, content: string, type?: string) =>
      useShowcaseStore.getState().openShowcase(title, content, type),
    close: () => useShowcaseStore.getState().closeShowcase(),
    dock: () => useShowcaseStore.getState().dock(),
    undock: () => useShowcaseStore.getState().undock(),
    minimize: () => useShowcaseStore.getState().minimize(),
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)