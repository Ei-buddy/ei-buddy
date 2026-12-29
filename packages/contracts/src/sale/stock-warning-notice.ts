/** Produto vendido sem saldo, como a api devolve no fechamento — RF-028. */
export type StockWarning = {
  readonly description: string
  readonly requested: number
  readonly available: number
}

/** `null` quando nao ha o que avisar. Aqui, e nao em cada tela: web e app dizem o mesmo. */
export function stockWarningNotice(warnings: readonly StockWarning[]): string | null {
  if (warnings.length === 0) return null
  const items = warnings.map(
    ({ description, requested, available }) =>
      `${description} (vendeu ${requested}, havia ${Math.max(available, 0)})`,
  )
  return `Venda feita sem estoque suficiente: ${items.join(', ')}. Confira a contagem.`
}
