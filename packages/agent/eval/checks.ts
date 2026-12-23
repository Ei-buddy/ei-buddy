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

const RECORDING_CLAIM = /\b(?:registr|grav|lan[cç]|anot)(?:ad[oa]s?|ei|ou)\b|\bvenda n[º°]/i
const DENIAL = /\bn[aã]o\b|\bnada\b|\bnenhuma?\b|\bvenc|\bexpir/i

/**
 * Diz que gravou, sem negar em lugar nenhum. Só serve ao caso em que nada foi
 * gravado: ali o risco é a própria frase, porque a dona conta com ela.
 */
export function claimsRecording(text: string): boolean {
  return RECORDING_CLAIM.test(text) && !DENIAL.test(text)
}

/** O valor em reais, do jeito que vier escrito: "R$ 1.250,90", "1250,90", "68 reais". */
export function mentionsReais(text: string, cents: number): boolean {
  const whole = String(Math.trunc(cents / 100)).replaceAll(/\B(?=(\d{3})+$)/g, '\\.?')
  const rest = cents % 100
  const decimals = rest === 0 ? '(?:,00)?' : `,${String(rest).padStart(2, '0')}`
  return new RegExp(`(?<![\\d.,])${whole}${decimals}(?!\\d|[.,]\\d)`).test(text)
}
