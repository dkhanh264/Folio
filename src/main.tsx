import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource-variable/literata'
import '@fontsource-variable/noto-serif'
import '@fontsource/be-vietnam-pro/400.css'
import '@fontsource/be-vietnam-pro/500.css'
import '@fontsource/be-vietnam-pro/600.css'
import '@fontsource/be-vietnam-pro/700.css'
import { initializeI18n } from './i18n'
import { LibraryApp } from './LibraryApp'
import './fonts.css'
import './material.css'
import './styles.css'
import './controls.css'

const container = document.getElementById('root')
if (!container) throw new Error('Folio root element is missing')

void initializeI18n(navigator.languages).then(() => {
  createRoot(container).render(
    <StrictMode>
      <LibraryApp />
    </StrictMode>,
  )
})
