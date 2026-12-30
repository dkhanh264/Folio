import { useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { CloseIcon, ImageIcon, TrashIcon } from './components/Icons'
import { errorKey, libraryApi } from './ipc'
import type { Book, BookStatus, BookUpdate, Collection } from './ipc.generated'

export const statuses: BookStatus[] = ['want', 'reading', 'finished']

export function Modal({
  title,
  busy,
  onClose,
  children,
}: {
  title: string
  busy: boolean
  onClose: () => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  const label = useId()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="library-dialog"
      aria-labelledby={label}
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) onClose()
      }}
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) onClose()
      }}
    >
      <div className="dialog-header">
        <h2 id={label} className="dialog-title">
          {title}
        </h2>
        <button
          type="button"
          className="icon-button"
          aria-label={t('close')}
          title={t('close')}
          disabled={busy}
          onClick={onClose}
        >
          <CloseIcon size={16} />
        </button>
      </div>
      {children}
    </dialog>
  )
}

function useMutation(onChange: () => void, onClose: () => void) {
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)

  async function run(task: () => Promise<unknown>, close = true) {
    setError(null)
    setBusy(true)
    try {
      await task()
      onChange()
      if (close) onClose()
    } catch (error) {
      setError(error)
    } finally {
      setBusy(false)
    }
  }
  return { error, busy, run }
}

export function BookEditor({
  book,
  collections,
  onDeleted,
  onClose,
  onChange,
}: {
  book: Book
  collections: Collection[]
  onDeleted: () => void
  onClose: () => void
  onChange: () => void
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState<BookUpdate>(() => ({
    id: book.id,
    title: book.title,
    author: book.author,
    language: book.language,
    status: book.status,
    collectionIds: book.collectionIds,
  }))
  const [confirm, setConfirm] = useState(false)
  const { error, busy, run } = useMutation(onChange, onClose)

  return (
    <Modal title={t('bookDetails')} busy={busy} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void run(() => libraryApi.update(draft))
        }}
        className="editor-form"
      >
        <label>
          {t('title')}
          <input
            required
            value={draft.title}
            onChange={(event) =>
              setDraft({ ...draft, title: event.target.value })
            }
          />
        </label>
        <label>
          {t('author')}
          <input
            value={draft.author}
            onChange={(event) =>
              setDraft({ ...draft, author: event.target.value })
            }
          />
        </label>
        <div className="editor-row">
          <label>
            {t('language')}
            <input
              value={draft.language}
              onChange={(event) =>
                setDraft({ ...draft, language: event.target.value })
              }
            />
          </label>
          <label>
            {t('filter')}
            <select
              aria-label={t('filter')}
              value={draft.status}
              onChange={(event) => {
                const status = statuses.find(
                  (candidate) => candidate === event.target.value,
                )
                if (status) setDraft({ ...draft, status })
              }}
            >
              {statuses.map((status) => (
                <option key={status} value={status}>
                  {t(status)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {collections.length > 0 && (
          <fieldset className="collection-checks">
            <legend>{t('addToCollections')}</legend>
            {collections.map((collection) => (
              <label className="collection-chip" key={collection.id}>
                <input
                  type="checkbox"
                  checked={draft.collectionIds.includes(collection.id)}
                  onChange={(event) => {
                    const collectionIds = event.target.checked
                      ? [...draft.collectionIds, collection.id]
                      : draft.collectionIds.filter((id) => id !== collection.id)
                    setDraft({ ...draft, collectionIds })
                  }}
                />
                <span>{collection.name}</span>
              </label>
            ))}
          </fieldset>
        )}
        <div className="editor-actions">
          <button
            type="button"
            className="button ghost"
            disabled={busy}
            onClick={() =>
              void run(
                () => libraryApi.replaceCover(book.id, t('changeCover')),
                false,
              )
            }
          >
            <ImageIcon size={15} />
            {t('changeCover')}
          </button>
          <button
            type="button"
            className="button danger"
            disabled={busy}
            onClick={() => setConfirm(true)}
          >
            <TrashIcon size={15} />
            {t('deleteBook')}
          </button>
        </div>
        {confirm && (
          <div className="delete-confirm">
            <p>{t('confirmDeleteBook', { title: book.title })}</p>
            <button
              type="button"
              className="button danger"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await libraryApi.deleteBook(book.id)
                  onDeleted()
                })
              }
            >
              <TrashIcon size={15} />
              {t('deleteBook')}
            </button>
            <button
              type="button"
              className="button ghost"
              onClick={() => setConfirm(false)}
            >
              {t('cancel')}
            </button>
          </div>
        )}
        {error != null && (
          <p className="error-text" role="alert">
            {t(errorKey(error))}
          </p>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="button ghost"
            disabled={busy}
            onClick={onClose}
          >
            {t('cancel')}
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            {t('save')}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function CollectionEditor({
  collection,
  onClose,
  onChange,
}: {
  collection: Collection | null
  onClose: () => void
  onChange: (id?: string) => void
}) {
  const { t } = useTranslation()
  const [name, setName] = useState(collection?.name ?? '')
  const [confirm, setConfirm] = useState(false)
  const { error, busy, run } = useMutation(() => undefined, onClose)

  return (
    <Modal
      title={t(collection ? 'editCollection' : 'newCollection')}
      busy={busy}
      onClose={onClose}
    >
      <form
        className="editor-form"
        onSubmit={(event) => {
          event.preventDefault()
          void run(async () =>
            onChange(
              await libraryApi.saveCollection(collection?.id ?? null, name),
            ),
          )
        }}
      >
        <label>
          {t('collectionName')}
          <input
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {error != null && (
          <p className="error-text" role="alert">
            {t(errorKey(error))}
          </p>
        )}
        {collection &&
          (confirm ? (
            <div className="delete-confirm">
              <p>{t('confirmDeleteCollection', { name: collection.name })}</p>
              <button
                type="button"
                className="button danger"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await libraryApi.deleteCollection(collection.id)
                    onChange()
                  })
                }
              >
                <TrashIcon size={15} />
                {t('deleteCollection')}
              </button>
              <button
                type="button"
                className="button ghost"
                onClick={() => setConfirm(false)}
              >
                {t('cancel')}
              </button>
            </div>
          ) : (
            <div className="editor-actions">
              <button
                type="button"
                className="button danger"
                disabled={busy}
                onClick={() => setConfirm(true)}
              >
                <TrashIcon size={15} />
                {t('deleteCollection')}
              </button>
            </div>
          ))}
        <div className="dialog-actions">
          <button
            type="button"
            className="button ghost"
            disabled={busy}
            onClick={onClose}
          >
            {t('cancel')}
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            {t('save')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
