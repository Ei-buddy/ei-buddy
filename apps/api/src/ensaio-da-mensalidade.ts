import type { ContaAsaas } from '@na-regua/billing'
import { motivoDoErro, planoPorCodigo } from '@na-regua/contracts'
import type { SubscriptionProvider } from '@na-regua/core'
import type { Achado } from './conferir-integracoes.js'

/**
 * A mensalidade inteira contra o Asaas de TESTE — NR-268.
 *
 * Os testes do adapter usam um Asaas de mentira, com a forma que a documentacao
 * descreve. O que eles nao respondem e se a documentacao esta certa: campo com
 * outro nome, fatura que demora a nascer, QR que nao vem. Aqui o mesmo adapter
 * assina, gera o Pix, aplica o cupom, troca de plano, paga e cancela no sandbox
 * — o ciclo que o primeiro lojista vai percorrer.
 *
 * Cada passo confere o que VOLTOU, e nao so que nao deu erro. O que e criado e
 * desfeito no fim, mesmo se algum passo falhar.
 *
 * So no sandbox. Em producao ele cobraria de verdade.
 */
export type EnsaioDeps = {
  readonly ambiente: 'sandbox' | 'producao'
  readonly provider: SubscriptionProvider
  readonly conta: Pick<ContaAsaas, 'garantirWebhook' | 'removerWebhook' | 'simularPagamento'>
  readonly novoId: () => string
  readonly agora: () => Date
  readonly esperar?: (ms: number) => Promise<void>
}

/** CPF de exemplo, valido nos digitos: o Asaas confere, mesmo no sandbox. */
const CPF_DE_TESTE = '24971563792'
/** Dominio reservado (RFC 2606): nada responde la, e nada nosso recebe aviso. */
const ENDERECO_DE_TESTE = 'https://example.com/webhooks/ensaio-da-mensalidade'

/**
 * Um token novo a cada ensaio, na forma que o Asaas aceita: 32 ou mais
 * caracteres, sem sequencia de numeros nem repeticao — por isso so letras, uma a
 * uma separadas.
 */
const tokenDeEnsaio = (id: string): string =>
  [...id.replace(/-/g, '')].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('-')

export async function ensaiarMensalidade(deps: EnsaioDeps): Promise<readonly Achado[]> {
  if (deps.ambiente !== 'sandbox') {
    return [
      {
        nivel: 'erro',
        titulo: 'Ensaio da mensalidade',
        detalhe: 'So roda com a chave de sandbox: em producao ele cobraria de verdade.',
      },
    ]
  }

  const esperar = deps.esperar ?? ((ms) => new Promise<void>((ok) => setTimeout(ok, ms)))
  const achados: Achado[] = []
  const companyId = deps.novoId()
  const { provider, conta } = deps

  /** Roda um passo; `false` quando falhou, para os que dependem dele pararem. */
  const passo = async (nome: string, fazer: () => Promise<string>): Promise<boolean> => {
    const titulo = `Ensaio: ${nome}`
    try {
      achados.push({ nivel: 'ok', titulo, detalhe: await fazer() })
      return true
    } catch (erro) {
      achados.push({ nivel: 'erro', titulo, detalhe: motivoDoErro(erro) })
      return false
    }
  }
  const exigir = (certo: boolean, oQue: string): void => {
    if (!certo) throw new Error(oQue)
  }
  const reais = (c: number) => `R$ ${(c / 100).toFixed(2)}`

  const completo = planoPorCodigo('completo')!.monthlyPriceCents
  const semNota = planoPorCodigo('sem-nota')!.monthlyPriceCents
  const comCupom = Math.round(completo * 0.8)
  /* Vence em 16 dias, como a primeira fatura de quem assina no teste gratis. */
  const vencimento = new Date(deps.agora().getTime() + 16 * 86_400_000).toISOString().slice(0, 10)

  let assinatura: string | undefined
  let fatura: string | undefined

  const pedido = async () => {
    const customerReference = await provider.ensureCustomer({
      companyId,
      name: 'Ensaio EiBuddy',
      cpfCnpj: CPF_DE_TESTE,
      email: null,
      mobilePhone: null,
    })
    return provider.createSubscription({
      companyId,
      customerReference,
      planCode: 'completo',
      amountCents: completo,
      firstDueDate: vencimento,
      externalReference: companyId,
      requestedAt: deps.agora().toISOString(),
    })
  }

  const assinou = await passo('assinar', async () => {
    const primeira = await pedido()
    assinatura = primeira.providerSubscriptionId
    const segunda = await pedido()
    exigir(
      segunda.providerSubscriptionId === assinatura,
      'assinar duas vezes criou DUAS mensalidades',
    )
    const dono = await provider.referenceOf(assinatura)
    exigir(dono === companyId, `a assinatura voltou com a referencia ${dono ?? 'vazia'}`)
    return 'Uma mensalidade so, mesmo pedindo duas vezes, e com a referencia da loja.'
  })

  if (assinou && assinatura !== undefined) {
    const id = assinatura
    const aberta = async () => {
      const f = await provider.openInvoice(id)
      if (f === null) throw new Error('nenhuma fatura em aberto')
      return f
    }

    await passo('fatura com Pix', async () => {
      /* A primeira fatura nasce logo depois da assinatura, e nao junto. */
      for (const pausa of [0, 1_000, 2_000, 4_000]) {
        if (pausa > 0) await esperar(pausa)
        if ((await provider.openInvoice(id)) !== null) break
      }
      const f = await aberta()
      fatura = f.invoiceId
      exigir(f.amountCents === completo, `veio ${reais(f.amountCents)}, e nao ${reais(completo)}`)
      exigir(f.dueDate === vencimento, `vence em ${f.dueDate}, e nao em ${vencimento}`)
      exigir(f.pix !== null, 'sem QR do Pix')
      return `${reais(f.amountCents)}, vencimento certo e QR do Pix pronto.`
    })

    await passo('cupom na primeira fatura', async () => {
      await provider.discountFirstInvoice(id, comCupom)
      const f = await aberta()
      exigir(f.amountCents === comCupom, `a fatura ficou em ${reais(f.amountCents)}`)
      return `A fatura caiu para ${reais(comCupom)}.`
    })

    await passo('troca de plano', async () => {
      await provider.changePlan(id, { planCode: 'sem-nota', amountCents: semNota })
      const f = await aberta()
      exigir(f.amountCents === semNota, `a fatura ficou em ${reais(f.amountCents)}`)
      return `A fatura em aberto passou para ${reais(semNota)}.`
    })

    if (fatura !== undefined) {
      const paga = fatura
      await passo('pagamento', async () => {
        await conta.simularPagamento(paga)
        /* O sandbox confirma em seguida, e nao na mesma resposta. */
        let s = await provider.invoiceStatus(id, paga)
        for (const pausa of [1_000, 2_000, 4_000]) {
          if (s.status === 'paid') break
          await esperar(pausa)
          s = await provider.invoiceStatus(id, paga)
        }
        exigir(s.status === 'paid', `a fatura continua "${s.status}"`)
        /* A mesma lista de onde sai a comissao do Parceiro — NR-279. */
        const registrada = (await provider.settledInvoices(id)).find((f) => f.invoiceId === paga)
        exigir(registrada !== undefined, 'a paga nao apareceu entre as mensalidades pagas')
        exigir(
          registrada?.amountCents === semNota && !registrada.refunded,
          'a mensalidade paga veio com outro valor',
        )
        return 'A consulta que libera a loja leu "paga", e a mensalidade entrou na lista das pagas.'
      })
    }
  }

  await passo('webhook', async () => {
    const entrada = {
      url: ENDERECO_DE_TESTE,
      authToken: tokenDeEnsaio(companyId),
      email: 'ensaio@example.com',
    }
    try {
      const criado = await conta.garantirWebhook(entrada)
      exigir(criado.desfecho === 'criado', 'ja havia um webhook de ensaio esquecido')
      const denovo = await conta.garantirWebhook(entrada)
      exigir(denovo.desfecho === 'atualizado', 'o segundo cadastro criou outro webhook')
      return 'Cadastra, e na segunda vez acerta o mesmo.'
    } finally {
      await conta.removerWebhook(ENDERECO_DE_TESTE)
    }
  })

  if (assinatura !== undefined) {
    const id = assinatura
    await passo('cancelar', async () => {
      const cancelar = () =>
        provider.cancelSubscription({
          companyId,
          providerSubscriptionId: id,
          reason: 'Ensaio da mensalidade',
          requestedAt: deps.agora().toISOString(),
        })
      await cancelar()
      /* Cancelar o que ja foi cancelado e sucesso, e nao erro. */
      await cancelar()
      exigir(
        (await provider.openInvoice(id)) === null,
        'sobrou fatura em aberto depois de cancelar',
      )
      return 'Encerrada, sem fatura em aberto, e cancelar de novo nao da erro.'
    })
  }

  return achados
}
