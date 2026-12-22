import type { SubscriptionNotice } from '@na-regua/contracts'
import { diasEntre, somarDias } from '@na-regua/domain'
import {
  deveAvisarDoFimDoTeste,
  fimDaTolerancia,
  type AssinaturaParaDecidir,
  type PoliticaDeAssinatura,
} from './estado.js'

/**
 * O que a loja precisa saber HOJE sobre a mensalidade — RF-111, RF-116.
 *
 * Uma regra so para a faixa do painel (web e app) e para o e-mail: se cada um
 * tivesse a sua, o lojista leria "faltam 3 dias" na tela e "acaba amanha" no
 * e-mail. Pura, como `avancar`: nao le relogio nem banco.
 *
 * | Aviso              | Quando                                                  |
 * | ------------------ | ------------------------------------------------------- |
 * | `trial_ending`     | teste acabando e nenhum plano escolhido                 |
 * | `invoice_due`      | plano escolhido e a fatura vence nos proximos dias      |
 * | `overdue`          | venceu, dentro da tolerancia                            |
 * | `block_soon`       | a tolerancia acabou: os ultimos dias antes do bloqueio  |
 * | `restricted`       | bloqueada — e como voltar                               |
 *
 * A antecedencia de "vai vencer" e a mesma do fim do teste (QST-002: 6 dias).
 * Sem o aviso de vencimento, a loja em dia so descobriria a mensalidade do mes
 * depois de atrasar: o Pix nao debita sozinho, e os lembretes do Asaas ficam
 * desligados de proposito (`ensureCustomer`).
 */
export function avisoDoDia(
  assinatura: AssinaturaParaDecidir,
  hoje: string,
  politica: PoliticaDeAssinatura,
): SubscriptionNotice | null {
  const { status, fimDoTeste, proximoVencimento } = assinatura
  const ate = (data: string): number => Math.max(0, diasEntre(hoje, data))

  /* Quem pediu para cancelar ja decidiu: "escolha um plano" todo dia seria
     insistencia. A tela de Assinatura diz ate quando a loja funciona. */
  if ((assinatura.usaAte ?? null) !== null) return null

  if (status === 'trial' && proximoVencimento === null) {
    return fimDoTeste !== null && deveAvisarDoFimDoTeste(fimDoTeste, hoje, politica)
      ? { kind: 'trial_ending', date: fimDoTeste, daysLeft: ate(fimDoTeste) }
      : null
  }

  if ((status === 'trial' || status === 'active') && proximoVencimento !== null) {
    const desde = somarDias(proximoVencimento, -politica.diasDeAvisoDoFimDoTeste)
    return hoje >= desde && hoje <= proximoVencimento
      ? { kind: 'invoice_due', date: proximoVencimento, daysLeft: ate(proximoVencimento) }
      : null
  }

  if (status === 'overdue') {
    const limite = fimDaTolerancia(proximoVencimento, politica)
    if (limite === null || proximoVencimento === null) return null
    const fimDoPrazoComum = somarDias(proximoVencimento, politica.diasDeTolerancia)
    return {
      kind: hoje > fimDoPrazoComum ? 'block_soon' : 'overdue',
      date: limite,
      daysLeft: ate(limite),
    }
  }

  if (status === 'restricted') return { kind: 'restricted', date: null, daysLeft: 0 }

  return null
}
