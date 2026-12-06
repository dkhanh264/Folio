import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal } from '../LibraryDialogs'
import type { Annotation, HighlightStyle } from '../ipc.generated'
import {
  highlightColors,
  highlightStyles,
  type AnnotationAnchor,
} from './annotations'

export function SelectionTools({
  disabled,
  highlight,
  note,
  copy,
  readFromHere,
  dismiss,
}: {
  disabled: boolean
  highlight: (color: HighlightStyle) => void
  note: () => void
  copy: () => void
  readFromHere: () => void
  dismiss: () => void
}) {
  const { t } = useTranslation()
  return (
    <div
      role="group"
      aria-label={t('reader.selectedText')}
      className="reader-selection"
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse') event.preventDefault()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') dismiss()
      }}
    >
      {highlightStyles.map((color) => (
        <button
          className="button reader-mark-style"
          type="button"
          key={color}
          title={t(`reader.${color}`)}
          aria-label={t(`reader.${color}`)}
          disabled={disabled}
          onClick={() => highlight(color)}
        >
          {color === 'underline' ? (
            <u aria-hidden="true">A</u>
          ) : (
            <span style={{ background: highlightColors[color] }} />
          )}
        </button>
      ))}
      <button
        className="button"
        type="button"
        disabled={disabled}
        onClick={note}
      >
        {t('reader.addNote')}
      </button>
      <button className="button" type="button" onClick={copy}>
        {t('reader.copyText')}
      </button>
      <button className="button" type="button" onClick={readFromHere}>
        {t('speech.readFromHere')}
      </button>
      <button
        className="button reader-mark-style"
        type="button"
        onClick={dismiss}
        aria-label={t('close')}
        title={t('close')}
      >
        ×
      </button>
    </div>
  )
}

export function AnnotationList({
  items,
  busy,
  jump,
  edit,
  remove,
}: {
  items: Annotation[]
  busy: boolean
  jump: (cfi: string) => void
  edit: (item: Annotation) => void
  remove: (id: string) => void
}) {
  const { t } = useTranslation()
  if (!items.length) return <p className="muted">{t('reader.noAnnotations')}</p>
  return (
    <ul className="reader-annotations">
      {items.map((item) => (
        <li key={item.id}>
          <button
            className="reader-annotation-entry"
            type="button"
            onClick={() => jump(item.cfi)}
          >
            <strong>
              {item.color && item.color !== 'underline' && (
                <span style={{ background: highlightColors[item.color] }} />
              )}
              {t(`reader.${item.color ?? item.kind}`)}
            </strong>
            {item.text && <q>{item.text}</q>}
            {item.note && <span className="reader-note-text">{item.note}</span>}
          </button>
          <div className="reader-annotation-actions">
            {item.kind === 'note' && (
              <button
                className="text-button"
                type="button"
                disabled={busy}
                onClick={() => edit(item)}
              >
                {t('reader.editNote')}
              </button>
            )}
            <button
              className="text-button"
              type="button"
              disabled={busy}
              onClick={() => remove(item.id)}
            >
              {t('reader.deleteAnnotation')}
            </button>
          </div>
        </li>
      ))}
    </ul>
  )
}

export interface NoteEditorDraft extends AnnotationAnchor {
  note: string | null
}

export function NoteEditor({
  draft,
  busy,
  feedback,
  close,
  save,
}: {
  draft: NoteEditorDraft
  busy: boolean
  feedback: string | null
  close: () => void
  save: (note: string) => void
}) {
  const { t } = useTranslation()
  const input = useId()
  const [note, setNote] = useState(draft.note ?? '')
  return (
    <Modal
      title={t(draft.note === null ? 'reader.addNote' : 'reader.editNote')}
      busy={busy}
      onClose={close}
    >
      <form
        className="reader-note-form"
        onSubmit={(event) => {
          event.preventDefault()
          if (note.trim()) save(note.trim())
        }}
      >
        <q>{draft.text}</q>
        <label htmlFor={input}>{t('reader.note')}</label>
        <textarea
          id={input}
          rows={5}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          required
        />
        {feedback && <p role="alert">{t(feedback)}</p>}
        <div className="dialog-actions">
          <button
            className="button"
            type="button"
            onClick={close}
            disabled={busy}
          >
            {t('cancel')}
          </button>
          <button
            className="button primary"
            type="submit"
            disabled={busy || !note.trim()}
          >
            {t('save')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
