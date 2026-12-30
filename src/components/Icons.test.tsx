import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import * as icons from './Icons'

describe('Folio icons', () => {
  it('keeps the same grid, inherited color and accessible button label at small sizes', () => {
    for (const Icon of Object.values(icons)) {
      const svg = renderToStaticMarkup(<Icon size={14} className="test" />)
      expect(svg).toContain('viewBox="0 0 24 24"')
      expect(svg).toContain('width="14" height="14"')
      expect(svg).toContain('class="folio-icon test"')
      expect(svg).toContain('stroke="currentColor"')
      expect(svg).toContain('aria-hidden="true"')
      expect(svg).toContain('focusable="false"')
    }
  })

  it('distinguishes saved bookmarks from available bookmarks', () => {
    expect(renderToStaticMarkup(<icons.BookmarkIcon />)).toContain('folio-tint')
    expect(renderToStaticMarkup(<icons.BookmarkIcon filled />)).not.toContain(
      'folio-tint',
    )
  })
})
