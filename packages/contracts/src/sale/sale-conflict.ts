import { z } from 'zod'
import { idSchema } from '../common/primitives.js'

/**
 * A venda foi recusada porque JA existe outra no lugar dela — TRI-017, TRI-023.
 *
 * Vai em `error.details` do 409 de `POST /sales`. A mensagem sozinha nao basta: a
 * tela precisa saber o que faltou gravar para oferecer a venda so disso.
 */
const itemQuantitySchema = z.object({ productId: idSchema, quantity: z.number().int() })

/** Item lido da venda gravada, com o nome que ficou nela. */
const registeredItemSchema = z.object({
  /** Nulo no item avulso, sem produto. */
  productId: idSchema.nullable(),
  description: z.string(),
  quantity: z.number().int(),
})

export const saleConflictSchema = z.discriminatedUnion('reason', [
  /** A chave ja tinha uma venda, e o conteudo de agora e outro. */
  z.object({
    reason: z.literal('sale_already_registered'),
    sale: z.object({ id: idSchema, number: z.number().int(), totalCents: z.number().int() }),
    registeredItems: z.array(registeredItemSchema),
    /** Pedido agora e fora da venda gravada. */
    missingItems: z.array(itemQuantitySchema),
    /** Na venda gravada e fora do pedido de agora. */
    extraItems: z.array(registeredItemSchema),
  }),
  z.object({
    reason: z.literal('quote_already_sold'),
    sale: z.object({ id: idSchema, number: z.number().int() }),
  }),
])

export type SaleConflict = z.infer<typeof saleConflictSchema>
