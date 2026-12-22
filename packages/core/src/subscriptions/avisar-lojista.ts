import type { Subscription, SubscriptionNotice } from '@na-regua/contracts'
import type { SubscriptionNotices } from '../ports/subscription-notices.js'
import type { EmailSender } from '../ports/password-reset.js'
import { hojeDaLoja } from '../dia-no-fuso.js'

export type AvisarLojistaDeps = {
  readonly notices: SubscriptionNotices
  /** O envio que LANCA quando o e-mail nao sai: so se registra o que saiu. */
  readonly email: EmailSender
  /** Endereco da web, para o link da tela de Assinatura. */
  readonly webUrl: string
}

/** O desfecho do aviso de hoje — vai para a contagem da varredura. */
export type DesfechoDoAviso = 'enviado' | 'ja-avisada' | 'sem-dono'

/**
 * Manda o aviso de hoje aos donos da loja, uma vez por assunto — RF-111, RF-116.
 *
 * Um e-mail por pessoa. Basta UM sair para o aviso ficar registrado: com um
 * endereco quebrado entre os socios, exigir todos mandaria o mesmo e-mail todo
 * dia para quem ja recebeu. Se nenhum sai, lanca, e a varredura do dia
 * seguinte tenta de novo.
 */
export async function avisarLojista(
  deps: AvisarLojistaDeps,
  entrada: {
    readonly assinatura: Subscription
    readonly aviso: SubscriptionNotice
    readonly agora: Date
  },
): Promise<DesfechoDoAviso> {
  const { assinatura, aviso, agora } = entrada
  const chave = {
    companyId: assinatura.companyId,
    kind: aviso.kind,
    reference: referenciaDoAviso(assinatura, agora),
  }
  if (await deps.notices.jaAvisou(chave)) return 'ja-avisada'

  const { loja, donos } = await deps.notices.destinatarios(assinatura.companyId)
  if (donos.length === 0) return 'sem-dono'

  const { assunto, corpo } = textoDoAviso(aviso, assinatura, loja)
  const link = `${deps.webUrl}/app/assinatura`
  const envios = await Promise.allSettled(
    donos.map((d) =>
      deps.email.send({
        to: d.email,
        subject: assunto,
        text: [`Olá, ${primeiroNome(d.nome)}!`, '', ...corpo, '', link, '', 'Equipe EiBuddy'].join(
          '\n',
        ),
      }),
    ),
  )
  if (!envios.some((e) => e.status === 'fulfilled')) {
    throw (envios[0] as PromiseRejectedResult).reason
  }

  await deps.notices.registrar({ ...chave, sentAt: agora })
  return 'enviado'
}

/** Sobre qual fatura (ou teste) o aviso fala — o que faz o do mes que vem sair. */
function referenciaDoAviso(a: Subscription, agora: Date): string {
  return a.nextDueDate ?? a.trialEndsAt?.slice(0, 10) ?? hojeDaLoja(agora)
}

function textoDoAviso(
  aviso: SubscriptionNotice,
  assinatura: Subscription,
  loja: string,
): { assunto: string; corpo: readonly string[] } {
  const vencimento = assinatura.nextDueDate === null ? null : dia(assinatura.nextDueDate)
  switch (aviso.kind) {
    case 'trial_ending':
      return {
        assunto: `O teste grátis da ${loja} acaba ${quando(aviso.daysLeft, aviso.date!)}`,
        corpo: [
          `O período de teste da ${loja} no EiBuddy vai até ${dia(aviso.date!)}.`,
          'Para continuar vendendo e lançando sem parar, escolha um plano em Assinatura. A primeira mensalidade só vence no fim do teste: escolher agora não encurta os seus dias grátis.',
        ],
      }
    case 'invoice_due':
      return {
        assunto: `A mensalidade da ${loja} vence ${quando(aviso.daysLeft, aviso.date!)}`,
        corpo: [
          `A mensalidade da ${loja} no EiBuddy vence em ${dia(aviso.date!)}.`,
          'O pagamento é por Pix, na tela de Assinatura, e é confirmado na hora. Se você já pagou, pode ignorar este aviso.',
        ],
      }
    case 'overdue':
      return {
        assunto: `A mensalidade da ${loja} está atrasada`,
        corpo: [
          `A mensalidade da ${loja} venceu em ${vencimento} e ainda não foi paga.`,
          `A loja continua funcionando normalmente até ${dia(aviso.date!)}. Para não parar, pague por Pix na tela de Assinatura.`,
        ],
      }
    case 'block_soon':
      return {
        assunto: `${loja}: o acesso será restrito depois de ${dia(aviso.date!)}`,
        corpo: [
          `A mensalidade da ${loja} venceu em ${vencimento} e segue em aberto.`,
          `Depois de ${dia(aviso.date!)}, a loja deixa de registrar vendas e lançamentos. Consultar e exportar continuam liberados, e nada é apagado.`,
          'Pague por Pix na tela de Assinatura e o acesso segue normal.',
        ],
      }
    case 'restricted':
      return {
        assunto: `O acesso da ${loja} está restrito`,
        corpo: [
          vencimento === null
            ? `O período de teste da ${loja} terminou sem um plano escolhido.`
            : `A mensalidade da ${loja} venceu em ${vencimento} e não foi paga.`,
          'Por isso, novas vendas e lançamentos estão bloqueados. Seus dados continuam salvos, e consultar e exportar seguem liberados.',
          vencimento === null
            ? 'Para voltar, escolha um plano e pague por Pix na tela de Assinatura: o acesso volta na hora.'
            : 'Para voltar, pague por Pix na tela de Assinatura: o acesso volta na hora.',
        ],
      }
  }
}

function dia(data: string): string {
  const [a, m, d] = data.split('-')
  return `${d}/${m}/${a}`
}

function quando(dias: number, data: string): string {
  if (dias === 0) return 'hoje'
  return dias === 1 ? 'amanhã' : `em ${dia(data)}`
}

const primeiroNome = (nome: string): string => nome.trim().split(/\s+/u)[0] ?? ''
