import interLatin from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url'
import interVietnamese from '@fontsource-variable/inter/files/inter-vietnamese-wght-normal.woff2?url'
import literataLatin from '@fontsource-variable/literata/files/literata-latin-wght-normal.woff2?url'
import literataVietnamese from '@fontsource-variable/literata/files/literata-vietnamese-wght-normal.woff2?url'
import notoLatin from '@fontsource-variable/noto-serif/files/noto-serif-latin-wght-normal.woff2?url'
import notoVietnamese from '@fontsource-variable/noto-serif/files/noto-serif-vietnamese-wght-normal.woff2?url'
import vietnamLatin from '@fontsource/be-vietnam-pro/files/be-vietnam-pro-latin-400-normal.woff2?url'
import vietnamTypeface from '@fontsource/be-vietnam-pro/files/be-vietnam-pro-vietnamese-400-normal.woff2?url'
import vietnamBoldLatin from '@fontsource/be-vietnam-pro/files/be-vietnam-pro-latin-700-normal.woff2?url'
import vietnamBoldTypeface from '@fontsource/be-vietnam-pro/files/be-vietnam-pro-vietnamese-700-normal.woff2?url'
import type { View } from '../../vendor/foliate-js/view.js'
import type { ReaderFont, ReaderSettings, ReaderTheme } from '../ipc.generated'

export const defaultSettings: ReaderSettings = {
  theme: 'system',
  font: 'original',
  flow: 'paginated',
  fontSize: 19,
  lineHeight: 1.55,
  margin: 30,
  justify: false,
  hyphenate: false,
  animate: true,
}

export const appearance = {
  light: { paper: '#ffffff', ink: '#18181b', link: '#2563eb', dark: false },
  sepia: { paper: '#f6efe2', ink: '#2f261e', link: '#8a4b26', dark: false },
  gray: { paper: '#e6e7e9', ink: '#1f2328', link: '#2c5282', dark: false },
  dark: { paper: '#161618', ink: '#ececef', link: '#93c5fd', dark: true },
  black: { paper: '#050506', ink: '#e8e8ec', link: '#93c5fd', dark: true },
}

type Palette = (typeof appearance)[Exclude<ReaderTheme, 'system'>]

export function palette(theme: ReaderTheme, systemDark: boolean): Palette {
  return appearance[
    theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
  ]
}

const vietnameseRange =
  'U+0102-0103,U+0110-0111,U+0128-0129,U+0168-0169,U+01A0-01A1,U+01AF-01B0,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+0329,U+1EA0-1EF9,U+20AB'

function faces(latin: string, vietnamese: string, weight: string) {
  function rule(url: string, range = '') {
    const source = new URL(url, window.location.href).href
    return `@font-face { font-family: FolioReader; src: url(${JSON.stringify(source)}) format('woff2'); font-weight: ${weight}; font-display: swap; ${range} }`
  }
  return `${rule(latin)}\n${rule(vietnamese, `unicode-range: ${vietnameseRange};`)}`
}

function fontCss(font: ReaderFont) {
  switch (font) {
    case 'original':
      return ''
    case 'literata':
      return faces(literataLatin, literataVietnamese, '200 900')
    case 'notoSerif':
      return faces(notoLatin, notoVietnamese, '100 900')
    case 'inter':
      return faces(interLatin, interVietnamese, '100 900')
    case 'beVietnamPro':
      return `${faces(vietnamLatin, vietnamTypeface, '400')}\n${faces(vietnamBoldLatin, vietnamBoldTypeface, '700')}`
  }
}

export function isPhoneLandscape() {
  return matchMedia(
    '(pointer: coarse) and (max-height: 540px) and (orientation: landscape)',
  ).matches
}

export function applyAppearance(
  view: View,
  settings: ReaderSettings,
  systemDark: boolean,
) {
  const renderer = view.renderer
  if (!renderer?.setStyles) return
  const colors = palette(settings.theme, systemDark)
  // Foliate parses the inline size as pixels, including in Scroll mode.
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
  renderer.setAttribute('max-column-count', '1')
  renderer.setAttribute('max-inline-size', `${41 * rem}px`)
  renderer.setAttribute('margin', `${settings.margin}px`)
  renderer.setAttribute('gap', '6%')
  renderer.toggleAttribute('animated', settings.animate)

  const customFont = settings.font !== 'original'
  renderer.setStyles(`${fontCss(settings.font)}
    :root {
      font-size: ${settings.fontSize}px !important;
      color-scheme: ${colors.dark ? 'dark' : 'light'};
      background: ${colors.paper} !important;
      scrollbar-width: thin;
      scrollbar-color: ${colors.ink}38 transparent;
    }
    body { font-size: 1rem !important; background: ${colors.paper} !important; }
    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: ${colors.ink}30; border-radius: 9999px; border: 2px solid transparent; background-clip: content-box; }
    ::-webkit-scrollbar-thumb:hover { background: ${colors.ink}50; background-clip: content-box; }
    :where(body, p, li, div, span, dd, dt, blockquote, h1, h2, h3, h4, h5, h6, em, strong) {
      color: ${colors.ink} !important;
      ${customFont ? `font-family: FolioReader, ${settings.font === 'inter' || settings.font === 'beVietnamPro' ? 'sans-serif' : 'serif'} !important;` : ''}
    }
    :where(body, p, li, dd, blockquote) {
      line-height: ${settings.lineHeight} !important;
      hyphens: ${settings.hyphenate ? 'auto' : 'manual'} !important;
    }
    :where(p, li, dd, blockquote) { text-align: ${settings.justify ? 'justify' : 'start'} !important; }
    :where(a, a *) { color: ${colors.link} !important; }
    body[data-folio-cover] {
      display: flex !important;
      height: ${settings.flow === 'paginated' ? '100vh' : 'var(--folio-scroll-height, auto)'} !important;
      align-items: center !important;
      justify-content: center !important;
      padding: 0 !important;
      box-sizing: border-box !important;
    }
    body[data-folio-cover] :is(div, p, figure, a) {
      width: 100% !important; margin: 0 !important; padding: 0 !important;
    }
    body[data-folio-cover] :is(img, svg) {
      display: block !important; width: 100% !important; height: auto !important;
      margin: auto !important; object-fit: contain !important;
    }
  `)
  // Switch axes only after installing the new chapter styles.
  renderer.setAttribute('flow', settings.flow)
}
