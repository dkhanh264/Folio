import { useTranslation } from 'react-i18next'
import type { TocItem } from '../../vendor/foliate-js/epub.js'
import type {
  ReaderFlow,
  ReaderFont,
  ReaderSettings,
  ReaderTheme,
} from '../ipc.generated'

const themes: ReaderTheme[] = [
  'system',
  'light',
  'sepia',
  'gray',
  'dark',
  'black',
]
const fonts: Readonly<Record<Exclude<ReaderFont, 'original'>, string>> = {
  literata: 'Literata',
  notoSerif: 'Noto Serif',
  inter: 'Inter',
  beVietnamPro: 'Be Vietnam Pro',
}
const flows: ReaderFlow[] = ['paginated', 'scrolled']

export function ReaderSettingsPanel({
  settings,
  change,
}: {
  settings: ReaderSettings
  change: (settings: ReaderSettings) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="reader-options">
      <label>
        {t('reader.theme')}
        <select
          aria-label={t('reader.theme')}
          value={settings.theme}
          onChange={(event) => {
            const theme = themes.find((value) => value === event.target.value)
            if (theme) change({ ...settings, theme })
          }}
        >
          {themes.map((theme) => (
            <option key={theme} value={theme}>
              {t(`reader.${theme}`)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('reader.font')}
        <select
          aria-label={t('reader.font')}
          value={settings.font}
          onChange={(event) => {
            const font = event.target.value as ReaderFont
            if (font === 'original' || Object.hasOwn(fonts, font))
              change({ ...settings, font })
          }}
        >
          <option value="original">{t('reader.original')}</option>
          {Object.entries(fonts).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('reader.layout')}
        <select
          aria-label={t('reader.layout')}
          value={settings.flow}
          onChange={(event) => {
            const flow = flows.find((value) => value === event.target.value)
            if (flow) change({ ...settings, flow })
          }}
        >
          {flows.map((flow) => (
            <option key={flow} value={flow}>
              {t(`reader.${flow}`)}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>
          {t('reader.size')} <output>{settings.fontSize}</output>
        </span>
        <input
          aria-label={t('reader.size')}
          type="range"
          min="12"
          max="42"
          value={settings.fontSize}
          onChange={(event) =>
            change({ ...settings, fontSize: event.target.valueAsNumber })
          }
        />
      </label>
      <label>
        <span>
          {t('reader.lineHeight')}{' '}
          <output>{settings.lineHeight.toFixed(2)}</output>
        </span>
        <input
          aria-label={t('reader.lineHeight')}
          type="range"
          min="1.2"
          max="2.2"
          step="0.05"
          value={settings.lineHeight}
          onChange={(event) =>
            change({ ...settings, lineHeight: event.target.valueAsNumber })
          }
        />
      </label>
      <label>
        <span>
          {t('reader.margin')} <output>{settings.margin}</output>
        </span>
        <input
          aria-label={t('reader.margin')}
          type="range"
          min="10"
          max="64"
          value={settings.margin}
          onChange={(event) =>
            change({ ...settings, margin: event.target.valueAsNumber })
          }
        />
      </label>
      <label className="reader-checkbox">
        <input
          type="checkbox"
          checked={settings.justify}
          onChange={(event) =>
            change({ ...settings, justify: event.target.checked })
          }
        />
        {t('reader.justify')}
      </label>
      <label className="reader-checkbox">
        <input
          type="checkbox"
          checked={settings.hyphenate}
          onChange={(event) =>
            change({ ...settings, hyphenate: event.target.checked })
          }
        />
        {t('reader.hyphenate')}
      </label>
      <label className="reader-checkbox">
        <input
          type="checkbox"
          checked={settings.animate}
          onChange={(event) =>
            change({ ...settings, animate: event.target.checked })
          }
        />
        {t('reader.animate')}
      </label>
    </div>
  )
}

export function ContentsList({
  entries,
  active,
  open,
}: {
  entries: TocItem[]
  active?: number | undefined
  open: (href: string) => void
}) {
  return (
    <ul className="reader-contents">
      {entries.map((item, index) => (
        <li key={item.id ?? `${item.label}-${index}`}>
          {item.href ? (
            <button
              type="button"
              aria-current={
                active !== undefined && item.id === active
                  ? 'location'
                  : undefined
              }
              onClick={() => {
                if (item.href) open(item.href)
              }}
            >
              {item.label}
            </button>
          ) : (
            <span>{item.label}</span>
          )}
          {item.subitems?.length ? (
            <ContentsList entries={item.subitems} active={active} open={open} />
          ) : null}
        </li>
      ))}
    </ul>
  )
}
