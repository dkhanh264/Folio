import { describe, expect, it } from 'vitest'
import { preferredUiLanguage } from './i18n'

describe('preferredUiLanguage', () => {
  it('matches Vietnamese regardless of region and case', () => {
    expect(preferredUiLanguage(['VI-vn'])).toBe('vi')
  })

  it('follows the order of supported system preferences', () => {
    expect(preferredUiLanguage(['fr-FR', 'vi-VN', 'en-US'])).toBe('vi')
    expect(preferredUiLanguage(['en-GB', 'vi-VN'])).toBe('en')
  })

  it('falls back to English for unsupported or missing preferences', () => {
    expect(preferredUiLanguage(['ja-JP'])).toBe('en')
    expect(preferredUiLanguage([])).toBe('en')
  })
})
