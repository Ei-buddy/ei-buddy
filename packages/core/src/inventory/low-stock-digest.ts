import type { ExecutionContext } from '../context.js'
import type { LowStockNotices, ProdutoAbaixoDoMinimo } from '../ports/low-stock.js'
import type { EmailSender } from '../ports/password-reset.js'
import type { SubscriptionNotices } from '../ports/subscription-notices.js'

export type LowStockDigestDeps = {
  readonly stock: LowStockNotices
  /** Os donos da loja — os mesmos que recebem os avisos da mensalidade. */
  readonly recipients: Pick<SubscriptionNotices, 'destinatarios'>
  /** O envio que LANCA quando o e-mail nao sai. */
  readonly email: EmailSender
  readonly webUrl: string
}

export type LowStockDigestResult = {
  readonly desfecho: 'enviado' | 'nada-novo' | 'sem-dono'
  readonly produtos: number
}

/** Quantos produtos o e-mail lista por extenso. */
export const PRODUTOS_NO_RESUMO = 30

/**
 * O resumo diario de estoque baixo: um e-mail so, com tudo o que caiu abaixo do
 * minimo desde o ultimo — US-013, RF-026.
 *
 * So entra o produto com minimo DEFINIDO: e o lojista dizendo do que quer ser
 * avisado. E cada produto entra uma vez por queda, senao o e-mail vira a mesma
 * lista toda manha ate a reposicao chegar.
 *
 * Um e-mail por dono. Basta um sair para valer: exigir todos repetiria o resumo
 * a quem ja recebeu, por causa de um endereco quebrado. Se nenhum sai, lanca, e
 * amanha os mesmos produtos entram de novo.
 */
export async function sendLowStockDigest(
  deps: LowStockDigestDeps,
  ctx: ExecutionContext,
): Promise<LowStockDigestResult> {
  const produtos = await deps.stock.newlyBelowMinimum(ctx.companyId)
  if (produtos.length === 0) return { desfecho: 'nada-novo', produtos: 0 }

  const { loja, donos } = await deps.recipients.destinatarios(ctx.companyId)
  if (donos.length === 0) return { desfecho: 'sem-dono', produtos: produtos.length }

  const envios = await Promise.allSettled(
    donos.map((d) =>
      deps.email.send({
        to: d.email,
        subject: assunto(produtos, loja),
        text: corpo(d.nome, loja, produtos, deps.webUrl),
      }),
    ),
  )
  if (!envios.some((e) => e.status === 'fulfilled')) {
    throw (envios[0] as PromiseRejectedResult).reason
  }

  await deps.stock.markNotified(
    ctx.companyId,
    produtos.map((p) => p.id),
    ctx.now,
  )
  return { desfecho: 'enviado', produtos: produtos.length }
}

function assunto(produtos: readonly ProdutoAbaixoDoMinimo[], loja: string): string {
  return produtos.length === 1
    ? `${produtos[0]!.description} está abaixo do estoque mínimo na ${loja}`
    : `${produtos.length} produtos abaixo do estoque mínimo na ${loja}`
}

function corpo(
  nome: string,
  loja: string,
  produtos: readonly ProdutoAbaixoDoMinimo[],
  webUrl: string,
): string {
  const listados = produtos.slice(0, PRODUTOS_NO_RESUMO)
  const resto = produtos.length - listados.length
  return [
    `Olá, ${nome.trim().split(/\s+/u)[0] ?? ''}!`,
    '',
    `Desde o último aviso, ${produtos.length === 1 ? 'este produto ficou' : 'estes produtos ficaram'} abaixo do estoque mínimo na ${loja}:`,
    '',
    ...listados.map((p) => `- ${p.description}: ${saldo(p)} (mínimo ${p.minStock})`),
    ...(resto > 0 ? [`- e mais ${resto}`] : []),
    '',
    `Veja em Produtos: ${webUrl}/app/produtos`,
    '',
    'Cada produto aparece aqui uma vez por queda. O mínimo de cada um se muda no cadastro do produto.',
    '',
    'Equipe EiBuddy',
  ].join('\n')
}

/** Negativo existe: a venda sai mesmo sem saldo, e "restam -3" ninguem entende. */
function saldo(p: ProdutoAbaixoDoMinimo): string {
  if (p.stock < 0) return `faltam ${-p.stock} ${p.unitOfMeasure} (vendido sem saldo)`
  return p.stock === 0 ? 'acabou' : `${p.stock} ${p.unitOfMeasure} em estoque`
}
