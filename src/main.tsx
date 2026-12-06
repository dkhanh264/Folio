import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { initializeI18n } from './i18n'
import { LibraryApp } from './LibraryApp'
import './styles.css'

const container = document.getElementById('root')
if (!container) throw new Error('Folio root element is missing')

void initializeI18n(navigator.languages).then(() => {
  createRoot(container).render(
    <StrictMode>
      <LibraryApp />
    </StrictMode>,
  )
})
