import { CRITICAL_QUEUES } from '@na-regua/observability/node'
import { describe, expect, it } from 'vitest'
import { QUEUES } from './queues.js'

/**
 * A lista do que alerta na primeira falha acompanha as filas — FR-009, NR-405.
 *
 * Fila nova REPROVA aqui ate alguem decidir: entra na lista de
 * `packages/observability`, ou nas excecoes abaixo, com o motivo.
 */
const QUEUES_THAT_DO_NOT_ALERT: Readonly<Record<string, string>> = {
  'conversation-purge': 'limpeza: roda de novo amanha',
  'low-stock-digest': 'e-mail de estoque',
  'bank-sync': 'extrato: importar de novo nao perde nada',
  'invoice-xml-archive': 'a nota ja saiu, e a volta da hora seguinte tenta de novo',
  'weekly-digest': 'o Discord e o proprio destino: se ele esta fora, o alerta tambem nao chega',
}

describe('filas de venda, nota ou cobranca', () => {
  it('toda fila foi classificada, e a lista nao tem nome morto', () => {
    const classified = [...Object.keys(CRITICAL_QUEUES), ...Object.keys(QUEUES_THAT_DO_NOT_ALERT)]
    expect(Object.values(QUEUES).sort()).toEqual(classified.sort())
  })
})
