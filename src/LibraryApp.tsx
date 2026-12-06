import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookGrid } from './BookGrid'
import { BookEditor, CollectionEditor, statuses } from './LibraryDialogs'
import { errorKey, libraryApi } from './ipc'
import { useLibrary } from './libraryStore'
import { useFileImports } from './useFileImports'
import { Reader } from './reader/Reader'
import type { BookSort, Collection } from './ipc.generated'

const sorts: BookSort[] = ['recent', 'title', 'author', 'added']
type Editor =
  | { kind: 'book'; id: string }
  | { kind: 'collection'; value: Collection | null }

function ImportStatus() {
  const { t } = useTranslation()
  const {
    isImporting,
    importProgress,
    importSummary,
    importError,
    dismissImport,
  } = useLibrary()
  if (!isImporting && !importSummary && importError == null) return null
  const fraction =
    importProgress && importProgress.bytesTotal > 0
      ? Math.min(1, importProgress.bytesRead / importProgress.bytesTotal)
      : 0
  return (
    <section className="import-status" aria-live="polite">
      {isImporting ? (
        <>
          <div className="status-line">
            <strong>
              {importProgress
                ? t('importing', {
                    index: importProgress.index,
                    total: importProgress.total,
                  })
                : t('startingImport')}
            </strong>
            <span className="muted">{importProgress?.name}</span>
          </div>
          {importProgress && (
            <progress
              max={importProgress.total}
              value={importProgress.index - 1 + fraction}
              aria-label={t('importEpubs')}
            />
          )}
        </>
      ) : (
        <>
          <div className="status-line">
            <strong>
              {importError != null
                ? t(errorKey(importError))
                : t('imported', { count: importSummary?.imported ?? 0 })}
            </strong>
            <button
              className="text-button"
              type="button"
              onClick={dismissImport}
            >
              {t('close')}
            </button>
          </div>
          {importSummary?.failures.length ? (
            <ul className="import-errors">
              {importSummary.failures.map(({ name, error }, index) => (
                <li key={`${name}-${index}`}>
                  <b>{name}</b> · {t(errorKey(error))}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  )
}

export function LibraryApp() {
  const { t } = useTranslation()
  const {
    filter,
    setFilter,
    snapshot,
    loadError,
    refresh,
    enqueueImport,
    reportImportError,
  } = useLibrary()
  const [view, setView] = useState<'library' | 'collections'>('library')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [reader, setReader] = useState<{ id: string; title: string } | null>(
    null,
  )
  const [picking, setPicking] = useState(false)
  const isDragging = useFileImports()

  useEffect(() => {
    const timer = window.setTimeout(
      () => void refresh(),
      filter.query ? 140 : 0,
    )
    return () => window.clearTimeout(timer)
  }, [filter, refresh])

  const collections = snapshot?.collections ?? []
  const currentCollection = collections.find(
    (collection) => collection.id === filter.collectionId,
  )
  const book =
    editor?.kind === 'book'
      ? snapshot?.books.find((book) => book.id === editor.id)
      : undefined

  function openLibrary(collectionId: string | null) {
    setFilter({ collectionId, query: '', status: null })
    setView('library')
  }

  async function pick() {
    setPicking(true)
    try {
      const paths = await libraryApi.pick(t('importEpubs'))
      if (!paths.length) return
      openLibrary(null)
      enqueueImport(paths)
    } catch (error) {
      reportImportError(error)
    } finally {
      setPicking(false)
    }
  }

  if (reader)
    return (
      <Reader
        key={reader.id}
        id={reader.id}
        title={reader.title}
        onBack={() => {
          setReader(null)
          void refresh()
        }}
      />
    )

  const title =
    view === 'collections'
      ? t('collections')
      : (currentCollection?.name ?? t('library'))
  return (
    <div className="app-shell">
      <aside className="masthead">
        <span className="brand">Folio</span>
        <nav className="library-nav" aria-label={t('library')}>
          <button
            type="button"
            aria-current={
              view === 'library' && !currentCollection ? 'page' : undefined
            }
            onClick={() => openLibrary(null)}
          >
            {t('allBooks')}
          </button>
          <button
            type="button"
            aria-current={view === 'collections' ? 'page' : undefined}
            onClick={() => setView('collections')}
          >
            {t('collections')}
          </button>
          <div className="sidebar-collections">
            {collections.map((collection) => (
              <button
                type="button"
                key={collection.id}
                aria-current={
                  view === 'library' && collection.id === currentCollection?.id
                    ? 'page'
                    : undefined
                }
                onClick={() => openLibrary(collection.id)}
              >
                {collection.name}
              </button>
            ))}
          </div>
        </nav>
      </aside>

      <main className="library-main">
        <header className="library-header">
          <div>
            <h1>{title}</h1>
            {view === 'library' && snapshot && (
              <p className="muted">
                {t('bookCount', { count: snapshot.books.length })}
              </p>
            )}
          </div>
          <div className="header-actions">
            {view === 'collections' ? (
              <button
                type="button"
                className="button primary"
                onClick={() => setEditor({ kind: 'collection', value: null })}
              >
                + {t('newCollection')}
              </button>
            ) : (
              <>
                {currentCollection && (
                  <button
                    type="button"
                    className="button"
                    onClick={() =>
                      setEditor({
                        kind: 'collection',
                        value: currentCollection,
                      })
                    }
                  >
                    {t('editCollection')}
                  </button>
                )}
                <button
                  type="button"
                  className="button primary"
                  disabled={picking}
                  onClick={() => void pick()}
                >
                  + {t('importEpubs')}
                </button>
              </>
            )}
          </div>
        </header>

        <ImportStatus />
        {loadError != null && (
          <div className="load-error" role="alert">
            <span>{t(errorKey(loadError))}</span>
            <button
              className="button"
              type="button"
              onClick={() => void refresh()}
            >
              {t('retry')}
            </button>
          </div>
        )}
        {view === 'collections' ? (
          <section className="collection-list">
            {collections.length === 0 && (
              <p className="muted">{t('noCollections')}</p>
            )}
            {collections.map((collection) => (
              <div className="collection-row" key={collection.id}>
                <button
                  className="collection-open"
                  type="button"
                  onClick={() => openLibrary(collection.id)}
                >
                  <strong>{collection.name}</strong>
                  <span className="muted">
                    {t('bookCount', { count: collection.bookCount })}
                  </span>
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() =>
                    setEditor({ kind: 'collection', value: collection })
                  }
                >
                  {t('editCollection')}
                </button>
              </div>
            ))}
          </section>
        ) : (
          <>
            <section className="library-filters" aria-label={t('filter')}>
              <input
                type="search"
                aria-label={t('search')}
                placeholder={t('search')}
                value={filter.query}
                onChange={(event) => setFilter({ query: event.target.value })}
              />
              <select
                aria-label={t('sort')}
                value={filter.sort}
                onChange={(event) => {
                  const sort = sorts.find(
                    (value) => value === event.target.value,
                  )
                  if (sort) setFilter({ sort })
                }}
              >
                {sorts.map((sort) => (
                  <option key={sort} value={sort}>
                    {t(sort)}
                  </option>
                ))}
              </select>
              <select
                aria-label={t('filter')}
                value={filter.status ?? ''}
                onChange={(event) =>
                  setFilter({
                    status:
                      statuses.find((value) => value === event.target.value) ??
                      null,
                  })
                }
              >
                <option value="">{t('allStatuses')}</option>
                {statuses.map((status) => (
                  <option key={status} value={status}>
                    {t(status)}
                  </option>
                ))}
              </select>
            </section>
            {snapshot ? (
              snapshot.books.length > 0 ? (
                <BookGrid
                  key={`${filter.collectionId}-${filter.status}-${filter.sort}`}
                  books={snapshot.books}
                  open={(id) => {
                    const selected = snapshot.books.find(
                      (item) => item.id === id,
                    )
                    if (selected) setReader({ id, title: selected.title })
                  }}
                  details={(id) => setEditor({ kind: 'book', id })}
                />
              ) : (
                <section className="empty-library">
                  <div className="book-mark" aria-hidden="true" />
                  <h2 className="empty-title">
                    {t(
                      filter.query || filter.status
                        ? 'noMatches'
                        : currentCollection
                          ? 'collectionEmpty'
                          : 'emptyTitle',
                    )}
                  </h2>
                  {!filter.query && !filter.status && (
                    <p className="muted">
                      {t(
                        currentCollection
                          ? 'collectionHint'
                          : 'emptyDescription',
                      )}
                    </p>
                  )}
                </section>
              )
            ) : (
              loadError == null && (
                <p className="loading muted" role="status">
                  {t('loading')}
                </p>
              )
            )}
          </>
        )}
      </main>
      {isDragging && (
        <div className="drop-overlay" role="status">
          <div>{t('dropEpubs')}</div>
        </div>
      )}
      {book && (
        <BookEditor
          key={book.id}
          book={book}
          collections={collections}
          onClose={() => setEditor(null)}
          onChange={() => void refresh()}
        />
      )}
      {editor?.kind === 'collection' && (
        <CollectionEditor
          collection={editor.value}
          onClose={() => setEditor(null)}
          onChange={(id) => {
            if (id) openLibrary(id)
            else if (editor.value?.id === filter.collectionId) openLibrary(null)
            void refresh()
          }}
        />
      )}
    </div>
  )
}
