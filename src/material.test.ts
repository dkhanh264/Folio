import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
const styles = readFileSync(new URL('./material.css', import.meta.url), 'utf8')

// Exercise the actual tokens used by the application, including explicit
// reader themes while the OS is in the opposite mode.
const schemes = [
  ...styles.matchAll(/color-scheme:\s*(light|dark);([^}]+)/g),
].map(([, scheme, rules]) => ({
  scheme,
  colors: Object.fromEntries(
    [...rules!.matchAll(/--md-([\w-]+):\s*(#[a-f0-9]{6});/gi)].map(
      ([, key, hex]) => [key, hex!],
    ),
  ),
}))

function luminance(hex: string) {
  const channel = (index: number) => {
    const v = parseInt(hex.slice(index, index + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

describe('Material color roles', () => {
  it('uses the same dark palette in the library and explicit dark reader', () => {
    const dark = schemes.filter(({ scheme }) => scheme === 'dark')
    expect(dark).toHaveLength(2)
    expect(dark[0]?.colors).toEqual(dark[1]?.colors)
    expect(schemes.some(({ scheme }) => scheme === 'light')).toBe(true)
  })

  it('keeps text legible on the surfaces, controls and feedback messages', () => {
    for (const { scheme, colors } of schemes) {
      for (const [fg, bg] of [
        ['on-surface', 'surface'],
        ['on-surface', 'high'],
        ['on-variant', 'highest'],
        ['on-primary', 'primary'],
        ['on-primary-container', 'primary-container'],
        ['on-secondary-container', 'secondary-container'],
        ['on-tertiary-container', 'tertiary-container'],
        ['inverse-on-surface', 'inverse-surface'],
        ['error', 'high'],
        ['primary', 'container'],
      ] as const) {
        const a = luminance(colors[fg]!)
        const b = luminance(colors[bg]!)
        expect(
          (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
          scheme + ' ' + fg + ' on ' + bg,
        ).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})
