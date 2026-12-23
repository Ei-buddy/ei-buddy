import { createSaleUsage, type CartLine, type SaleUsage } from '@na-regua/contracts/sale-usage'
import { useEffect, useRef, useState } from 'react'
import { trackUsage } from './usage-events'

/** Escrita, e nao lida do roteador: ao sair da tela ele ja e o da proxima. */
const SALE_SCREEN = '/pdv'

/** O que a tela mostra agora. */
type SaleOnScreen = {
  /** Cliente escolhido ou carrinho com item. */
  readonly isStarted: boolean
  readonly items: readonly CartLine[]
  /** Formas de pagamento que a pessoa escolheu; zero enquanto nao tocou nem fechou. */
  readonly paymentCount: number
}

const EMPTY: SaleOnScreen = { isStarted: false, items: [], paymentCount: 0 }

/**
 * A venda do balcao — NR-414. A regra e a do site.
 *
 * Aqui a tela continua montada quando a pessoa vai a outra pelo menu, e o carrinho
 * espera por ela: isso nao e abandono. So e quando ela cancela a venda ou a tela e
 * desmontada, que e quando o carrinho se perde.
 */
export function useSaleUsage({ isStarted, items, paymentCount }: SaleOnScreen): SaleUsage {
  const [sale] = useState(() => createSaleUsage((name) => trackUsage(name, SALE_SCREEN)))
  const seen = useRef(EMPTY)

  useEffect(() => {
    const before = seen.current
    seen.current = { isStarted, items, paymentCount }
    /* `start` nao repete com a venda aberta. Depois de fechar uma venda pode sobrar
       item no carrinho, e a seguinte comeca na primeira mudanca dele. */
    if (isStarted) sale.start()
    sale.cartChanged(before.items, items)
    if (paymentCount > before.paymentCount) sale.paymentChosen()
  }, [sale, isStarted, items, paymentCount])

  useEffect(() => () => sale.abandon(), [sale])

  return sale
}
