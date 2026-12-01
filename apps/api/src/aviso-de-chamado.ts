import type { EmailSender, SupportAlertDirectory, SupportTicketAlert } from '@na-regua/core'
import { motivoDoErro } from './motivo-do-erro.js'

/**
 * O aviso de chamado novo por e-mail — DEC-029, NR-220.
 *
 * Decisao de 15/11: todo Super Admin recebe. Um e-mail por pessoa (e nao um
 * so com todos em copia): ninguem ve o endereco dos outros, e o que falhar
 * para um nao impede os demais.
 *
 * Sai pelo mesmo envio da troca de senha (SMTP ou log). Sem SMTP configurado,
 * o aviso vai para o log e a fila da Plataforma continua sendo a fonte.
 *
 * ## O que fica no log — NR-252
 *
 * O caso de uso engole qualquer falha daqui (o aviso nunca derruba o chamado),
 * e por isso "abri um chamado e o e-mail nao veio" nao tinha resposta: sem
 * Super Admin ativo, banco fora e envio feito eram o mesmo silencio. Agora o
 * aviso registra quantos destinatarios teve, ou por que nao saiu. Cada e-mail
 * aceito aparece tambem como `e-mail entregue ao servidor SMTP` (NR-250).
 * Nenhuma linha leva endereco.
 */

const ROTULO_DA_CATEGORIA: Record<string, string> = {
  financeiro: 'Financeiro',
  cadastro: 'Cadastro',
  vendas: 'Vendas',
  tecnico: 'Técnico',
  outro: 'Outro',
}

export function criarAvisoDeChamado(deps: {
  readonly email: EmailSender
  readonly diretorio: SupportAlertDirectory
  /** Endereco da web, para o link da fila. */
  readonly webUrl: string
}): SupportTicketAlert {
  return {
    chamadoAberto: async (c) => {
      try {
        await avisar(c)
      } catch (erro) {
        console.warn(
          JSON.stringify({
            level: 40,
            msg: 'aviso de chamado novo falhou',
            protocolo: c.protocol,
            motivo: motivoDoErro(erro),
          }),
        )
      }
    },
  }

  async function avisar(c: Parameters<SupportTicketAlert['chamadoAberto']>[0]): Promise<void> {
    const [destinatarios, loja] = await Promise.all([
      deps.diretorio.destinatarios(),
      deps.diretorio.nomeDaLoja(c.companyId),
    ])
    if (destinatarios.length === 0) {
      console.warn(
        JSON.stringify({
          level: 40,
          msg: 'aviso de chamado novo sem destinatario: nenhum Super Admin ativo',
          protocolo: c.protocol,
        }),
      )
      return
    }

    const nomeDaLoja = loja ?? 'Uma loja'
    const assunto = `Novo chamado ${c.protocol} — ${nomeDaLoja}: ${c.subject}`
    const texto = [
      `${nomeDaLoja} abriu um chamado de suporte.`,
      '',
      `Protocolo: ${c.protocol}`,
      `Categoria: ${ROTULO_DA_CATEGORIA[c.category] ?? c.category}`,
      `Assunto: ${c.subject}`,
      `Quem escreveu: ${c.authorName}`,
      '',
      c.body,
      '',
      `Responder: ${deps.webUrl}/app/plataforma/chamados`,
    ].join('\n')

    const envios = await Promise.allSettled(
      destinatarios.map((d) => deps.email.send({ to: d.email, subject: assunto, text: texto })),
    )
    console.info(
      JSON.stringify({
        level: 30,
        msg: 'aviso de chamado novo',
        protocolo: c.protocol,
        destinatarios: destinatarios.length,
        falhas: envios.filter((e) => e.status === 'rejected').length,
      }),
    )
  }
}
