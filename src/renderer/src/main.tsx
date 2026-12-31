import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import './styles/tokens.css'
import './styles/base.css'
import './styles/shell.css'
import './styles/rail.css'
import './styles/ctxbar.css'
import './styles/files.css'
import './styles/statusbar.css'
import './styles/terminal.css'
import './styles/completion.css'
import './styles/dialogs.css'
import './styles/switch.css'
import './styles/select.css'
import './styles/file-dialog.css'
import './styles/updates.css'

const container = document.getElementById('root')
if (!container) throw new Error('#root missing')

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
