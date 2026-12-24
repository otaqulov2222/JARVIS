import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/control-bar.css'
import './styles/conversation-panel.css'
import './styles/system-intelligence-panel.css'
import './index.css'
import App from './App.tsx'

// Deliberately no StrictMode: its double-invoked effects would open the
// microphone and arm the wake-word engine twice, and the second subscription
// steals the audio stream from the first.
createRoot(document.getElementById('root')!).render(<App />)
