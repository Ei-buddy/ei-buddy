import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { MOBILE_SCREENS } from '@na-regua/contracts'
import { describe, expect, it } from 'vitest'

const APP = fileURLToPath(new URL('../../app', import.meta.url))

/** `(app)/index.tsx` e `/`: o grupo do expo-router nao entra no endereco. */
const screenFromFile = (file: string): string =>
  `/${file
    .replaceAll('\\', '/')
    .replace(/\.tsx$/, '')
    .split('/')
    .filter((segment) => !/^\(.*\)$/.test(segment) && segment !== 'index')
    .join('/')}`

describe('telas do app aceitas nos eventos de uso', () => {
  it('a lista e exatamente a das telas que existem', () => {
    const screens = readdirSync(APP, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.tsx'))
      .filter((file) => !/(_layout|\+not-found)\.tsx$/.test(file))
      .map(screenFromFile)

    expect([...MOBILE_SCREENS].sort()).toEqual([...new Set(screens)].sort())
  })
})
