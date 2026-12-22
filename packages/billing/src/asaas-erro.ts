/** `errors[0].description`, que e onde o Asaas explica a recusa. */
export function descricaoDoErro(corpo: Record<string, unknown>): string | undefined {
  const erros = Array.isArray(corpo.errors) ? (corpo.errors as Record<string, unknown>[]) : []
  const descricao = erros[0]?.description
  return typeof descricao === 'string' && descricao.trim() !== '' ? descricao.trim() : undefined
}

/**
 * O motivo que da para mostrar a quem esta pagando — RF-113.
 *
 * So no 400, que e o Asaas dizendo o que esta errado NO PEDIDO. Um 401 fala da
 * nossa chave e um 500 fala dele: nenhum dos dois o lojista resolve.
 */
export const motivoDaRecusa = (
  status: number,
  corpo: Record<string, unknown>,
): string | undefined => (status === 400 ? descricaoDoErro(corpo) : undefined)
