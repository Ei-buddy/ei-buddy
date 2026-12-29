/**
 * Os itens na ordem em que os produtos sao travados: por `id` — TRI-090.
 *
 * Na ordem do carrinho, duas vendas com os mesmos produtos ao contrario esperavam uma pela
 * outra, e o banco derrubava uma delas. Ver a ordem das travas em `docs/arquitetura/fluxos.md`.
 */
export const inLockOrder = <T extends { readonly productId: string }>(items: readonly T[]): T[] =>
  items.toSorted((a, b) => {
    const [first, second] = [a.productId.toLowerCase(), b.productId.toLowerCase()]
    return first === second ? 0 : first < second ? -1 : 1
  })
