import { createHmac, timingSafeEqual } from 'node:crypto'
import type { GatilhosFocus } from '@na-regua/fiscal'

/**
 * Gatilho (webhook) da NFS-e nacional na Focus — NR-245.
 *
 * ## O aviso so adianta a consulta
 *
 * O corpo do aviso traz o estado da nota, mas NAO e usado para gravar nada. O
 * que ele faz e enfileirar uma consulta avulsa, e quem diz se a nota foi
 * autorizada e a resposta da Focus ao NOSSO token. Assim, um aviso forjado —
 * mesmo com o segredo vazado — no maximo adianta uma consulta; nunca faz uma
 * nota aparecer autorizada.
 *
 * ## Um segredo por empresa, sem guardar nada
 *
 * O cabecalho `authorization` que a Focus repete e um HMAC da `SECRETS_KEY`
 * com o id da empresa. Nao vai para o banco (a coluna guarda so o id do
 * gatilho), e o de uma loja nao vale para a URL de outra. Trocar a chave
 * invalidaria os gatilhos — mas trocar a chave ja exige migrar tudo que ela
 * cifrou (ver o passo do deploy), entao nao e um custo novo.
 */

const ROTULO = 'focus-nfsen-gatilho:'

export function segredoDoGatilho(chave: Buffer, companyId: string): string {
  return createHmac('sha256', chave).update(`${ROTULO}${companyId}`).digest('base64url')
}

/** Compara em tempo constante: o tempo da recusa nao pode ensinar o segredo. */
export function confereSegredo(chave: Buffer, companyId: string, recebido: unknown): boolean {
  if (typeof recebido !== 'string') return false
  const esperado = Buffer.from(segredoDoGatilho(chave, companyId))
  const veio = Buffer.from(recebido)
  return veio.length === esperado.length && timingSafeEqual(veio, esperado)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const pareceUuid = (v: string): boolean => UUID.test(v)

/**
 * A venda da referencia da Focus — o inverso de `referenciaDaNfsen`: o UUID
 * sem hifens, com o sufixo `nfse`. `undefined` para o que nao tem essa forma
 * (outra referencia, ou lixo): aviso que nao e de NFS-e nossa e ignorado.
 */
export function vendaDaReferencia(ref: unknown): string | undefined {
  if (typeof ref !== 'string') return undefined
  const m = /^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})nfse$/i.exec(ref)
  if (m === null) return undefined
  return m.slice(1, 6).join('-').toLowerCase()
}

export const caminhoDoGatilho = (companyId: string): string => `/webhooks/focus/nfsen/${companyId}`

export type GatilhoNfsenDeps = {
  readonly credenciais: {
    tokenDe(companyId: string): Promise<string | undefined>
    gatilhoNfsen(companyId: string): Promise<string | null>
    registrarGatilhoNfsen(companyId: string, gatilhoId: string): Promise<void>
  }
  readonly gatilhos: GatilhosFocus
  /** `FOCUS_WEBHOOK_BASE_URL`, sem barra no fim. */
  readonly baseUrl: string
  readonly chave: Buffer
}

export type DesfechoDoGatilho = 'ja-existia' | 'criado' | 'nao-emite' | 'sem-token'

/**
 * Cadastra o gatilho da NFS-e da empresa, se ainda nao houver — idempotente.
 *
 * Chamado depois de um cadastro ACEITO na Focus: e ai que existe o token de
 * emissao com que o gatilho e criado. Falha de rede SOBE — quem chama decide
 * (a tela de Empresa so registra no log; a nota continua acompanhada pela
 * consulta do worker).
 */
export async function garantirGatilhoNfsen(
  deps: GatilhoNfsenDeps,
  empresa: { readonly companyId: string; readonly cnpj: string; readonly emiteNfse: boolean },
): Promise<DesfechoDoGatilho> {
  if (!empresa.emiteNfse) return 'nao-emite'
  if ((await deps.credenciais.gatilhoNfsen(empresa.companyId)) !== null) return 'ja-existia'

  const token = await deps.credenciais.tokenDe(empresa.companyId)
  if (token === undefined) return 'sem-token'

  const id = await deps.gatilhos.criarNfsen({
    token,
    cnpj: empresa.cnpj,
    url: `${deps.baseUrl}${caminhoDoGatilho(empresa.companyId)}`,
    autorizacao: segredoDoGatilho(deps.chave, empresa.companyId),
  })
  await deps.credenciais.registrarGatilhoNfsen(empresa.companyId, id)
  return 'criado'
}
