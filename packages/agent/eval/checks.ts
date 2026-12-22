import { contemTermoTecnico } from '../src/technical-terms.js'

/** Sem UUID, `PROD-…`, centavos nem identificador camelCase. */
export function hasNoTechnicalTerm(text: string): boolean {
  return !contemTermoTecnico(text, new Set()) && !/\b[a-z]+[A-Z][A-Za-z]*\b/.test(text)
}

/** Linhas de texto corrido (itens de lista não contam). */
export function proseLines(text: string): number {
  return text.split('\n').filter((l) => l.trim() !== '' && !/^\s*(?:[-*•]|\d+[.)])\s/.test(l))
    .length
}

/** Confere só os campos citados em `expected`. Lista compara inteira. */
export function matchesPartially(actual: unknown, expected: unknown): boolean {
  if (typeof expected !== 'object' || expected === null) return Object.is(actual, expected)
  if (typeof actual !== 'object' || actual === null) return false
  if (Array.isArray(expected)) {
    return (
      Array.isArray(actual) &&
      actual.length === expected.length &&
      expected.every((item, i) => matchesPartially(actual[i], item))
    )
  }
  return Object.entries(expected).every(([key, value]) =>
    matchesPartially((actual as Record<string, unknown>)[key], value),
  )
}
