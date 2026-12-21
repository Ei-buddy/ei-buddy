import { randomUUID } from 'node:crypto'
import { buildSuporteDeps, shutdown } from '../composition.js'

/**
 * Manda o aviso de chamado novo de verdade, sem abrir chamado — NR-258.
 *
 *   pnpm --filter @na-regua/api testar:aviso-de-chamado
 *
 * Na producao quem roda e o workflow "Testar aviso de chamado — VPS", dentro
 * do container da api, com o `.env.production` dela.
 *
 * ## Por que existe
 *
 * "Abri um chamado e o e-mail chegou para todos os Super Admin?" so se
 * responde em producao, e la ninguem entra pela linha de comando: o teste
 * exigia uma conta de loja e alguem clicando. Este script percorre o MESMO
 * caminho do chamado real a partir do aviso: a mesma funcao do banco que
 * escolhe os destinatarios (`platform_alert_recipients`, 0050) e o mesmo envio
 * SMTP da troca de senha. O que fica de fora — a tela, a rota e a gravacao do
 * chamado — ja e coberto pelos testes de ponta a ponta da CI.
 *
 * ## O que ele NAO faz
 *
 * Nao grava nada. O chamado e de mentira e nao entra no banco: a loja e um
 * identificador aleatorio (o e-mail diz "Uma loja") e o protocolo comeca com
 * TESTE, para ninguem confundir com atendimento de verdade.
 *
 * O resultado sai nas linhas de log que o aviso ja escreve (NR-252): quantos
 * destinatarios, quantas falhas, e um `e-mail entregue ao servidor SMTP` por
 * pessoa. Nenhuma linha leva endereco.
 */
async function principal(): Promise<void> {
  const { alerta } = buildSuporteDeps()
  /* A composicao sempre monta o aviso; o tipo admite ausencia porque a rota
     de suporte aceita deps sem ele (testes). Aqui, ausencia e defeito. */
  if (alerta === undefined) throw new Error('A composicao nao montou o aviso de chamado.')
  const agora = new Date()
  const protocolo = `TESTE-${agora.toISOString().slice(0, 16).replace(/[-:T]/g, '')}`

  await alerta.chamadoAberto({
    companyId: randomUUID(),
    ticketId: randomUUID(),
    protocol: protocolo,
    subject: 'Teste do aviso de chamado (pode ignorar)',
    category: 'tecnico',
    authorName: 'Teste automático',
    body:
      'Este e-mail confirma que o aviso de chamado novo chega a todos os Super Admin. ' +
      'Nenhum chamado foi aberto.',
  })

  console.info(JSON.stringify({ level: 30, msg: 'teste do aviso de chamado concluido', protocolo }))
}

principal()
  .catch((erro: unknown) => {
    console.error(erro)
    process.exitCode = 1
  })
  .finally(() => shutdown())
