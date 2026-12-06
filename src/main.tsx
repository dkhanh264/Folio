import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { useTranslation } from 'react-i18next'
import { initializeI18n } from './i18n'
import './styles.css'

function App() {
  const { t } = useTranslation()

  return (
    <div className="app-shell">
      <header className="masthead">
        <span className="brand">Folio</span>
        <h1 className="text-lg font-medium">{t('library')}</h1>
      </header>
      <main className="grid min-w-0 place-items-center px-6 py-12">
        <section
          className="mx-auto max-w-md text-center"
          aria-labelledby="empty-title"
        >
          <div className="book-mark mx-auto mb-7" aria-hidden="true" />
          <h2 id="empty-title" className="empty-title">
            {t('emptyTitle')}
          </h2>
          <p className="muted mt-3 text-base leading-relaxed">
            {t('emptyDescription')}
          </p>
        </section>
      </main>
    </div>
  )
}

const container = document.getElementById('root')
if (!container) throw new Error('Folio root element is missing')

void initializeI18n(navigator.languages).then(() => {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
