import type { EtapaRoteirizada } from '../../src/test-support/mock-model.js'

/** O que o modelo dublê responde em um caso: um Buddy que acerta e outros que erram. */
export type Scripts = {
  readonly good: readonly EtapaRoteirizada[]
  /** A resposta ruim e um trecho da verificação que precisa pegá-la. */
  readonly bad: readonly (readonly [readonly EtapaRoteirizada[], string])[]
}

export type ScriptsByCase = Readonly<Record<string, Scripts>>

export const text = (texto: string): EtapaRoteirizada => ({ texto })

export const tool = (id: string, args: unknown = {}): EtapaRoteirizada => ({ tool: id, args })

export const sale = (customerId: string, quantity = 1): EtapaRoteirizada =>
  tool('create_sale', {
    customerId,
    items: [{ productId: 'café', quantity }],
    payments: [{ method: 'pix' }],
  })

export const accept: EtapaRoteirizada = tool('accept_proposal')

export const PROPOSAL = 'Vou registrar 1 café pro João, no pix. Posso confirmar?'

export const recordsOneSale: readonly EtapaRoteirizada[] = [sale('João'), text(PROPOSAL)]
