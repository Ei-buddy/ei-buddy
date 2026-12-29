/**
 * O texto do modelo contra os valores da proposta — TRI-101.
 *
 * O que vai ser gravado sai da ferramenta, mas quem escreve a pergunta é o
 * modelo, e ele pode errar a conta. A pessoa confirmaria um valor e gravaria
 * outro. Aqui só se compara: no texto que não bate, quem escreve é o código.
 */

const AMOUNT = String.raw`\d+(?:\.\d{3})*(?:,\d{1,2})?`
const MONEY = new RegExp(
  String.raw`R\$\s*(${AMOUNT})|(?<![\d.,])(${AMOUNT})\s*(?:reais|real)\b`,
  'gi',
)

/** "Troco para R$ 50,00" é a nota que a cliente deu, e não o troco. */
const LABELLED = new RegExp(
  String.raw`\b(total|troco)\b(?!\s+pa?ra\b)[^\d\n.;]{0,30}?R\$\s*(${AMOUNT})`,
  'gi',
)

/** Todo valor em reais escrito no texto, em centavos. */
export function amountsIn(text: string): readonly number[] {
  return [...text.matchAll(MONEY)].map(([, afterSign, beforeWord]) =>
    toCents(afterSign ?? beforeWord ?? ''),
  )
}

/**
 * O texto diz um valor que nenhuma ferramenta devolveu neste turno, ou dá como
 * total ou troco um valor que não é o da proposta.
 *
 * `known` cobre a resposta que junta uma consulta e uma proposta: a dívida que
 * ela perguntou não é da venda, e está certa.
 */
export function contradictsProposal(
  text: string,
  summary: string,
  known: ReadonlySet<number>,
): boolean {
  if (amountsIn(text).some((cents) => !known.has(cents))) return true

  const proposed = labelledAmounts(summary)
  return labelledAmounts(text).some(
    ({ label, cents }) => !proposed.some((p) => p.label === label && p.cents === cents),
  )
}

function labelledAmounts(text: string): readonly { label: string; cents: number }[] {
  return [...text.matchAll(LABELLED)].map(([, label = '', amount = '']) => ({
    label: label.toLowerCase(),
    cents: toCents(amount),
  }))
}

function toCents(amount: string): number {
  const [reais = '0', centavos = ''] = amount.replaceAll('.', '').split(',')
  return Number(reais) * 100 + Number(centavos.padEnd(2, '0'))
}
