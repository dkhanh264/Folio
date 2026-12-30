import type { CSSProperties } from 'react'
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

const themeSwatches: Readonly<Record<ReaderTheme, CSSProperties>> = {
  system: {
    background: 'linear-gradient(135deg, #ffffff 50%, #161618 50%)',
    borderColor: '#a1a1aa',
  },
  light: {
    background: '#ffffff',
    borderColor: '#d4d4dc',
  },
  sepia: {
    background: '#f6efe2',
    borderColor: '#d6c5aa',
  },
  gray: {
    background: '#e6e7e9',
    borderColor: '#b8bcc4',
  },
  dark: {
    background: '#161618',
    borderColor: '#3f3f46',
  },
  black: {
    background: '#050506',
    borderColor: '#27272a',
  },
}

const fonts: Readonly<Record<Exclude<ReaderFont, 'original'>, string>> = {
  literata: 'Literata',
  notoSerif: 'Noto Serif',
  inter: 'Inter',
  beVietnamPro: 'Be Vietnam Pro',
}
const flows: ReaderFlow[] = ['paginated', 'scrolled']

export function rangeFill(value: number, min: number, max: number) {
  const fraction = Math.max(0, Math.min(1, (value - min) / (max - min)))
  return { '--filled': `${fraction * 100}%` } as CSSProperties
}

export function ReaderSettingsPanel({
  settings,
  change,
  viewMode,
  onViewModeChange,
}: {
  settings: ReaderSettings
  change: (settings: ReaderSettings) => void
  viewMode?: '3d' | 'text' | undefined
  onViewModeChange?: ((mode: '3d' | 'text') => void) | undefined
}) {
  const { t } = useTranslation()
  return (
    <div className="reader-options">
      <div className="option-group">
        <span className="option-label">{t('reader.theme')}</span>
        <div
          className="theme-swatches"
          role="group"
          aria-label={t('reader.theme')}
        >
          {themes.map((theme) => (
            <button
              key={theme}
              type="button"
              className="theme-swatch"
              aria-pressed={settings.theme === theme}
              onClick={() => change({ ...settings, theme })}
            >
              <span
                className="theme-swatch-dot"
                aria-hidden="true"
                style={themeSwatches[theme]}
              />
              <span>{t(`reader.${theme}`)}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="option-group">
        <span className="option-label">{t('reader.layout')}</span>
        <div
          className="segmented-control"
          role="group"
          aria-label={t('reader.layout')}
        >
          {onViewModeChange && (
            <button
              type="button"
              className="segmented-option"
              aria-pressed={viewMode === '3d'}
              onClick={() => onViewModeChange('3d')}
            >
              {t('reader.book3d')}
            </button>
          )}
          {flows.map((flow) => (
            <button
              key={flow}
              type="button"
              className="segmented-option"
              aria-pressed={viewMode !== '3d' && settings.flow === flow}
              onClick={() => {
                onViewModeChange?.('text')
                change({ ...settings, flow })
              }}
            >
              {t(`reader.${flow}`)}
            </button>
          ))}
        </div>
      </div>

      <label className="option-group">
        <span className="option-label">{t('reader.font')}</span>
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

      <div className="option-group">
        <label className="range-field">
          <span className="range-header">
            <span>{t('reader.size')}</span>
            <output>{settings.fontSize}</output>
          </span>
          <input
            aria-label={t('reader.size')}
            type="range"
            min="12"
            max="42"
            value={settings.fontSize}
            style={rangeFill(settings.fontSize, 12, 42)}
            onChange={(event) =>
              change({ ...settings, fontSize: event.target.valueAsNumber })
            }
          />
        </label>
        <label className="range-field">
          <span className="range-header">
            <span>{t('reader.lineHeight')}</span>
            <output>{settings.lineHeight.toFixed(2)}</output>
          </span>
          <input
            aria-label={t('reader.lineHeight')}
            type="range"
            min="1.2"
            max="2.2"
            step="0.05"
            value={settings.lineHeight}
            style={rangeFill(settings.lineHeight, 1.2, 2.2)}
            onChange={(event) =>
              change({ ...settings, lineHeight: event.target.valueAsNumber })
            }
          />
        </label>
        <label className="range-field">
          <span className="range-header">
            <span>{t('reader.margin')}</span>
            <output>{settings.margin}</output>
          </span>
          <input
            aria-label={t('reader.margin')}
            type="range"
            min="10"
            max="64"
            value={settings.margin}
            style={rangeFill(settings.margin, 10, 64)}
            onChange={(event) =>
              change({ ...settings, margin: event.target.valueAsNumber })
            }
          />
        </label>
      </div>

      <div className="option-group">
        <label className="reader-toggle">
          <span>{t('reader.justify')}</span>
          <input
            type="checkbox"
            checked={settings.justify}
            onChange={(event) =>
              change({ ...settings, justify: event.target.checked })
            }
          />
          <span className="toggle-track" aria-hidden="true" />
        </label>
        <label className="reader-toggle">
          <span>{t('reader.hyphenate')}</span>
          <input
            type="checkbox"
            checked={settings.hyphenate}
            onChange={(event) =>
              change({ ...settings, hyphenate: event.target.checked })
            }
          />
          <span className="toggle-track" aria-hidden="true" />
        </label>
        <label className="reader-toggle">
          <span>{t('reader.animate')}</span>
          <input
            type="checkbox"
            checked={settings.animate}
            onChange={(event) =>
              change({ ...settings, animate: event.target.checked })
            }
          />
          <span className="toggle-track" aria-hidden="true" />
        </label>
      </div>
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
