import React from 'react'
import ReactDOM from 'react-dom/client'
// Yuri's design tokens and the notch styles, reused in place.
import '@yuri-ui/index.css'
import StandaloneNotchApp from './StandaloneNotchApp'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <StandaloneNotchApp />
  </React.StrictMode>,
)
