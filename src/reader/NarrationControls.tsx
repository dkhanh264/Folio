import { useTranslation } from 'react-i18next'
import type { VoiceLibrary } from '../ipc.generated'
import type { NarrationOptions, NarrationState, Narrator } from './narration'

export function NarrationPlayer({
  state,
  narrator,
  openSettings,
  automaticVoice,
}: {
  state: NarrationState
  narrator: Narrator | null
  openSettings: () => void
  automaticVoice: boolean
}) {
  const { t } = useTranslation()
  const { sentence, voice, status } = state
  const languageBase = (tag: string) => tag.toLowerCase().split(/[-_]/)[0]
  const differentLanguage =
    automaticVoice &&
    sentence &&
    voice &&
    languageBase(sentence.language) !== 'und' &&
    languageBase(sentence.language) !== languageBase(voice.language)
  return (
    <section className="reader-narration" aria-label={t('speech.player')}>
      <div className="narration-details">
        <strong>{sentence?.chapter || t('speech.readAloud')}</strong>
        {voice && (
          <span className="narration-voice" title={voice.language}>
            {differentLanguage
              ? t('speech.fallback', {
                  language: sentence.language,
                  voice: voice.name,
                })
              : voice.engine === 'piper'
                ? `${voice.name} · ${t('speech.offline')}`
                : voice.name}
          </span>
        )}
        {status === 'loading' && (
          <span role="status">{t('speech.loading')}</span>
        )}
        {sentence && (
          <span className="narration-sentence">{sentence.text}</span>
        )}
      </div>
      <div className="narration-buttons">
        <button
          className="button"
          type="button"
          disabled={!sentence}
          onClick={() => void narrator?.step('sentence', -1)}
        >
          {t('speech.previousSentence')}
        </button>
        <button
          className="button primary"
          type="button"
          disabled={status === 'loading'}
          onClick={() => void narrator?.playPause()}
        >
          {t(status === 'paused' ? 'speech.resume' : 'speech.pause')}
        </button>
        <button
          className="button"
          type="button"
          disabled={!sentence}
          onClick={() => void narrator?.step('sentence', 1)}
        >
          {t('speech.nextSentence')}
        </button>
        <button
          className="button"
          type="button"
          onClick={() => narrator?.stop()}
        >
          {t('speech.stop')}
        </button>
        <button className="button" type="button" onClick={openSettings}>
          {t('speech.options')}
        </button>
      </div>
    </section>
  )
}

export function NarrationSettings({
  library,
  download,
  downloadBusy,
  downloadError,
  options,
  change,
  narrator,
  active,
}: {
  library: VoiceLibrary
  download: () => void
  downloadBusy: boolean
  downloadError: string | null
  options: NarrationOptions
  change: (options: NarrationOptions) => void
  narrator: Narrator | null
  active: boolean
}) {
  const { t } = useTranslation()
  const { voices, vivosDownloadable } = library
  const chosen = voices.find((voice) => voice.id === options.voiceId)
  return (
    <div className="reader-options">
      <label>
        {t('speech.voice')}
        <select
          value={options.voiceId ?? ''}
          onChange={(event) =>
            change({ ...options, voiceId: event.target.value || null })
          }
        >
          <option value="">{t('speech.automaticVoice')}</option>
          {voices.map((voice) => (
            <option key={voice.id} value={voice.id}>
              {voice.name} ({voice.language}
              {voice.engine === 'piper' ? `, ${t('speech.offline')}` : ''})
            </option>
          ))}
        </select>
      </label>
      {chosen?.id.startsWith('piper:vi-VN:vivos:') && (
        <p className="muted">{t('speech.vivosLimit')}</p>
      )}
      <button
        className="button"
        type="button"
        disabled={!chosen}
        onClick={() => {
          if (chosen) {
            const vietnamese = /^vi(?:-|$)/i.test(chosen.language)
            void narrator?.preview(
              vietnamese
                ? 'Xin chào. Mời bạn nghe thử giọng đọc tiếng Việt.'
                : 'Hello. This is a sample of the system voice in Folio.',
              chosen.language,
            )
          }
        }}
      >
        {t('speech.preview')}
      </button>
      {vivosDownloadable && (
        <section className="reader-voice-pack">
          <p>{t('speech.vivosDetails')}</p>
          <p className="muted">{t('speech.vivosOffline')}</p>
          <p className="muted">{t('speech.vivosLimit')}</p>
          <button
            className="button"
            type="button"
            disabled={downloadBusy}
            onClick={download}
          >
            {t(
              downloadBusy ? 'speech.downloadingVivos' : 'speech.downloadVivos',
            )}
          </button>
          {downloadError && <p role="alert">{t(downloadError)}</p>}
        </section>
      )}
      <label>
        {t('speech.rate')}
        <select
          value={options.rate}
          onChange={(event) =>
            change({ ...options, rate: Number(event.target.value) })
          }
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3].map((rate) => (
            <option key={rate} value={rate}>
              {rate}×
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('speech.sleep')}
        <select
          value={
            options.stopAtChapter ? 'chapter' : (options.stopAfterMinutes ?? '')
          }
          onChange={(event) => {
            const value = event.target.value
            change({
              ...options,
              stopAtChapter: value === 'chapter',
              stopAfterMinutes:
                value && value !== 'chapter' ? Number(value) : null,
            })
          }}
        >
          <option value="">{t('speech.noTimer')}</option>
          {[15, 30, 45, 60].map((minutes) => (
            <option key={minutes} value={minutes}>
              {t('speech.minutes', { minutes })}
            </option>
          ))}
          <option value="chapter">{t('speech.endChapter')}</option>
        </select>
      </label>
      <label className="reader-checkbox">
        <input
          type="checkbox"
          checked={options.follow}
          onChange={(event) =>
            change({ ...options, follow: event.target.checked })
          }
        />
        {t('speech.follow')}
      </label>
      <div className="narration-seek">
        <button
          className="button"
          type="button"
          disabled={!active}
          onClick={() => void narrator?.step('paragraph', -1)}
        >
          {t('speech.previousParagraph')}
        </button>
        <button
          className="button"
          type="button"
          disabled={!active}
          onClick={() => void narrator?.step('paragraph', 1)}
        >
          {t('speech.nextParagraph')}
        </button>
        <button
          className="button"
          type="button"
          disabled={!active}
          onClick={() => void narrator?.step('chapter', -1)}
        >
          {t('speech.previousChapter')}
        </button>
        <button
          className="button"
          type="button"
          disabled={!active}
          onClick={() => void narrator?.step('chapter', 1)}
        >
          {t('speech.nextChapter')}
        </button>
      </div>
    </div>
  )
}
