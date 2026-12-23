import { useEffect, useRef, useState } from 'react'
import { createSaleUsage, type CartLine, type SaleUsage } from '@na-regua/contracts/sale-usage'
import { flushUsage, trackUsage } from '@/lib/usage-events'

/** Escrita, e nao lida do endereco: ao sair da tela ele ja e o da proxima. */
const SALE_SCREEN = '/app/vendas/nova'

/** O que a tela mostra agora. */
type SaleOnScreen = {
  /** Cliente escolhido, venda sem cliente ou orcamento carregado. */
  readonly isStarted: boolean
  readonly items: readonly CartLine[]
  readonly paymentCount: number
}

const EMPTY: SaleOnScreen = { isStarted: false, items: [], paymentCount: 0 }

/**
 * A venda desta tela, que conta como abandonada se a tela sumir no meio — NR-413.
 *
 * Inicio, item e pagamento saem da DIFERENCA entre um estado e o seguinte. Assim nao
 * importa por onde o item entrou: catalogo, leitor ou orcamento.
 */
export function useSaleUsage({ isStarted, items, paymentCount }: SaleOnScreen): SaleUsage {
  const [sale] = useState(() => createSaleUsage((name) => trackUsage(name, SALE_SCREEN)))
  const seen = useRef(EMPTY)

  useEffect(() => {
    const before = seen.current
    seen.current = { isStarted, items, paymentCount }
    if (isStarted && !before.isStarted) sale.start()
    sale.cartChanged(before.items, items)
    if (paymentCount > before.paymentCount) sale.paymentChosen()
  }, [sale, isStarted, items, paymentCount])

  useEffect(() => {
    const onPageHide = ({ persisted }: PageTransitionEvent): void => {
      /* Guardada pelo navegador, a pagina pode voltar e a venda ser concluida. */
      if (persisted) return
      sale.abandon()
      flushUsage()
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      sale.abandon()
    }
  }, [sale])

  return sale
}
