import type { CouponApplication, CouponCheck, CouponRejectionCode } from '@na-regua/contracts'
import { Money } from '@na-regua/money'
import type { CompanyId } from '../context.js'
import type { CouponRedemption, CouponRepository } from '../ports/coupon-repository.js'

export type PreviewCouponDeps = {
  readonly coupons: CouponRepository
  /** Preco do plano, em centavo. Vem de quem sabe o catalogo. */
  readonly precoDoPlanoCents: number
}

/**
 * Mostra o desconto ANTES de confirmar — RF-114, RF-115.
 *
 * ## Quem decide se o cupom vale e o SQL
 *
 * `coupon_lookup` (migrations 0014 e 0024) devolve `active` e `reason` ja
 * calculados. Refazer essa conta aqui daria duas respostas para "este cupom
 * vale?", e elas divergiriam na primeira mudanca de regra. O trabalho deste
 * caso de uso e traduzir o motivo em frase e calcular o valor final.
 *
 * ## Nao resgata nada
 *
 * Previa que consome cota e o lojista digitando o codigo para ver o preco e
 * perdendo o cupom sem assinar. O resgate (`coupon_redemption_record`) so
 * acontece quando a assinatura e criada.
 *
 * A consequencia honesta e uma corrida: entre ver o preco e confirmar, alguem
 * pode levar a ultima cota. Quem cria a assinatura confere de novo — prometer
 * reserva aqui seria travar cota de quem so estava espiando o preco.
 *
 * ## Sem `ExecutionContext`
 *
 * Pelo mesmo motivo de `startTrial`: isto roda no cadastro, quando quem
 * digitou o codigo ainda nao tem empresa.
 */
export async function previewCoupon(
  deps: PreviewCouponDeps,
  entrada: { readonly code: string },
): Promise<CouponApplication> {
  /* Normalizado aqui, e nao na tela, para que web, mobile e assistente nao
     tenham tres ideias de que "parceiro10 " e. (A funcao SQL ja compara sem
     caixa; o `trim` e o que ela nao faz.) */
  const codigo = normalizarCodigo(entrada.code)

  const cupom = await deps.coupons.lookup(codigo)

  if (cupom === undefined) return recusa('not_found', MENSAGENS.not_found)

  if (!cupom.active) {
    const motivo: CouponRejectionCode = cupom.reason === 'ok' ? 'not_found' : cupom.reason
    return recusa(motivo, MENSAGENS[motivo])
  }

  return aplicado(
    { couponId: cupom.couponId, code: codigo, discountPercent: cupom.discountPercent },
    deps.precoDoPlanoCents,
  )
}

const aplicado = (
  cupom: CouponRedemption,
  precoDoPlanoCents: number,
): Extract<CouponApplication, { status: 'applied' }> => {
  const desconto = descontoEmCentavos(cupom.discountPercent, precoDoPlanoCents)
  return {
    status: 'applied',
    couponId: cupom.couponId,
    code: cupom.code,
    discountCents: desconto,
    finalCents: precoDoPlanoCents - desconto,
    /* Um ciclo, pela ADR-0013 — e explicito porque a tela precisa dizer qual
       e, ou o lojista assina esperando desconto para sempre. */
    cycles: 1,
  }
}

/**
 * A previa para uma loja que JA existe — NR-278, RF-114.
 *
 * Uma empresa usa um cupom na vida (ADR-0013). Quem digitou o cupom no cadastro
 * ja resgatou, e e aquele que vale na primeira mensalidade, com o percentual
 * COPIADO no resgate: cupom vencido ou editado depois nao tira o desconto de
 * quem se cadastrou contando com ele. Outro codigo e recusado aqui, antes de
 * falar com o provedor.
 */
export async function previewCouponForCompany(
  deps: PreviewCouponDeps,
  entrada: { readonly companyId: CompanyId; readonly code: string },
): Promise<CouponApplication> {
  const resgate = await deps.coupons.redemptionOf(entrada.companyId)
  if (resgate === undefined) return previewCoupon(deps, entrada)

  if (normalizarCodigo(resgate.code) !== normalizarCodigo(entrada.code)) {
    return recusa(
      'already_redeemed',
      `Esta loja já usou o cupom ${resgate.code}, e só dá para usar um. É ele que vale na primeira mensalidade.`,
    )
  }
  return aplicado(resgate, deps.precoDoPlanoCents)
}

/**
 * Confere o cupom de quem indicou, no cadastro — RF-114, RF-115.
 *
 * O `previewCoupon` sem o preco: quem digita o cupom no cadastro ainda nao tem
 * plano (QST-002), entao a resposta e quem indicou e o percentual. Mesma
 * normalizacao e mesmas frases, para o cadastro e a assinatura nao recusarem o
 * mesmo codigo com palavras diferentes.
 */
export async function checkCoupon(
  deps: Pick<PreviewCouponDeps, 'coupons'>,
  entrada: { readonly code: string },
): Promise<CouponCheck> {
  const codigo = normalizarCodigo(entrada.code)
  const cupom = await deps.coupons.lookup(codigo)

  if (cupom === undefined) return recusa('not_found', MENSAGENS.not_found)
  if (!cupom.active) {
    const motivo: CouponRejectionCode = cupom.reason === 'ok' ? 'not_found' : cupom.reason
    return recusa(motivo, MENSAGENS[motivo])
  }

  return {
    status: 'valid',
    code: codigo,
    referrerLabel: cupom.referrerLabel,
    discountPercent: cupom.discountPercent,
  }
}

/* A funcao SQL ja compara sem caixa; o `trim` e o que ela nao faz. */
export const normalizarCodigo = (codigo: string): string => codigo.trim().toUpperCase()

const recusa = (
  code: CouponRejectionCode,
  message: string,
): { status: 'rejected'; rejection: { code: CouponRejectionCode; message: string } } => ({
  status: 'rejected',
  rejection: { code, message },
})

/**
 * As frases, num lugar so.
 *
 * Cada uma leva a uma acao diferente de quem le — e e por isso que a RF-115
 * pede o motivo exato em vez de "cupom invalido". `inactive` nao diz "invalido"
 * de proposito: o cupom de parceiro aguardando aprovacao pode vir a valer, e
 * mandar a pessoa embora seria perder uma indicacao que o parceiro ja fez.
 */
const MENSAGENS: Record<CouponRejectionCode, string> = {
  not_found: 'Não encontramos este cupom.',
  revoked: 'Este cupom não está mais válido.',
  inactive: 'Este cupom ainda não está liberado. Tente de novo em alguns dias.',
  expired: 'Este cupom venceu.',
  exhausted: 'Este cupom já atingiu o limite de usos.',
  already_redeemed: 'Esta loja já usou um cupom.',
}

/**
 * O desconto em centavo, nunca maior que o proprio preco.
 *
 * O teto existe porque `discount_percent` e dado de banco: um cupom gravado
 * com 120% zeraria a mensalidade e seguiria para um valor NEGATIVO, que viraria
 * uma recorrencia que ninguem sabe o que faz. Com o teto, o pior caso e um
 * ciclo gratuito.
 *
 * `Money.percentage`, e nao `preco * taxa / 100`: 30% de R$ 89,90 vira
 * R$ 26,969999999 em ponto flutuante.
 */
function descontoEmCentavos(percentual: number, precoCents: number): number {
  const bruto = Number(Money.fromCents(precoCents).percentage(percentual).cents)
  return Math.min(bruto, precoCents)
}
