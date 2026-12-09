import { type CSSProperties, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  CloseIcon,
  CopyIcon,
  HeadphonesIcon,
  NoteIcon,
} from '../components/Icons'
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
      <div className="selection-swatches">
        {highlightStyles.map((color) => (
          <button
            className="reader-mark-style"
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
              <span
                aria-hidden="true"
                style={{ background: highlightColors[color] }}
              />
            )}
          </button>
        ))}
      </div>
      <span className="selection-divider" aria-hidden="true" />
      <button
        className="selection-action"
        type="button"
        disabled={disabled}
        onClick={note}
      >
        <NoteIcon size={15} />
        <span>{t('reader.addNote')}</span>
      </button>
      <button className="selection-action" type="button" onClick={copy}>
        <CopyIcon size={15} />
        <span>{t('reader.copyText')}</span>
      </button>
      <button className="selection-action" type="button" onClick={readFromHere}>
        <HeadphonesIcon size={15} />
        <span>{t('speech.readFromHere')}</span>
      </button>
      <span className="selection-divider" aria-hidden="true" />
      <button
        className="icon-button"
        type="button"
        onClick={dismiss}
        aria-label={t('close')}
        title={t('close')}
      >
        <CloseIcon size={15} />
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
        <li
          key={item.id}
          className="reader-annotation-card"
          style={
            item.color && item.color !== 'underline'
              ? ({
                  '--mark-color': highlightColors[item.color],
                } as CSSProperties)
              : undefined
          }
        >
          <button
            className="reader-annotation-entry"
            type="button"
            onClick={() => jump(item.cfi)}
          >
            <span className="reader-annotation-meta">
              {item.color && item.color !== 'underline' && (
                <span
                  aria-hidden="true"
                  style={{ background: highlightColors[item.color] }}
                />
              )}
              {t(`reader.${item.color ?? item.kind}`)}
            </span>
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
            className="button ghost"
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
