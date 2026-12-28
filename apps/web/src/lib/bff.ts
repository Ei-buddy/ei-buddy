import 'server-only'
import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { chamarApi, chamarApiArquivo } from './api-server'
import { SESSION_COOKIE } from './session'

/**
 * O encaminhamento do BFF, num lugar so — NR-013, NR-076.
 *
 * Todo handler daqui faz a mesma coisa: pega o token do cookie `httpOnly`,
 * chama a api e traduz a resposta. Escrito a mao em cada arquivo, o pedaco que
 * some primeiro e o `if (token === undefined)` — e um handler sem ele nao falha
 * em desenvolvimento (a api recusa e a tela mostra erro), so deixa de proteger.
 *
 * `import 'server-only'`: se este modulo entrar num componente de cliente por
 * engano, o build quebra em vez de mandar o cookie para o navegador.
 */

/** Status que a especificacao proibe de ter corpo. */
const SEM_CORPO = new Set([204, 205, 304])

const semSessao = () =>
  NextResponse.json(
    { error: { code: 'UNAUTHORIZED', message: 'Entre na sua conta para continuar.' } },
    { status: 401 },
  )

/**
 * A chave de idempotencia que a tela mandou, para seguir com o pedido — RNF-043.
 *
 * Repassada, nunca gerada aqui: uma chave nova por tentativa nao protege nada.
 */
export function chaveDaTentativa(request: Request): Pick<OpcoesDeEncaminhamento, 'headers'> {
  const chave = request.headers.get('idempotency-key')
  return chave === null ? {} : { headers: { 'idempotency-key': chave } }
}

export type OpcoesDeEncaminhamento = {
  readonly method?: string
  readonly body?: unknown
  /**
   * Forca o codigo do sucesso.
   *
   * Raro: por padrao o status da API e REPASSADO, porque ele carrega
   * informacao — 201 criou, 200 era reenvio. Use so quando a rota do BFF tiver
   * um contrato proprio, e sabendo que achata a distincao.
   */
  readonly okStatus?: number
  /** Cabecalhos extras. Ver `chamarApi`. */
  readonly headers?: Record<string, string>
  /** Teto de espera proprio. Ver `chamarApi`; diga no handler por que precisa. */
  readonly timeoutMs?: number
}

export async function encaminhar(
  caminho: string,
  opcoes: OpcoesDeEncaminhamento = {},
): Promise<NextResponse> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value
  if (token === undefined) return semSessao()

  const r = await chamarApi(caminho, {
    method: opcoes.method,
    body: opcoes.body,
    token,
    headers: opcoes.headers,
    ...(opcoes.timeoutMs === undefined ? {} : { timeoutMs: opcoes.timeoutMs }),
  })

  const status = opcoes.okStatus ?? r.status

  /*
   * 204 nao pode ter corpo — e `NextResponse.json` SEMPRE escreve um.
   *
   * O resultado era um 500 no BFF para uma api que respondeu certo:
   * "Invalid response status code 204", estourando dentro do helper. O
   * comentario abaixo mostra que o 204 ja tinha sido pensado, mas so pelo lado
   * do CORPO; o status continuava passando direto para `json()`, que o recusa.
   *
   * Vale para toda a familia sem corpo (204, 205, 304), e nao so para o 204
   * que apareceu primeiro.
   */
  if (r.ok && SEM_CORPO.has(status)) return new NextResponse(null, { status })

  return r.ok
    ? /* `dados` vem indefinido quando a api responde 204 (apagar conta do
         plano, por exemplo). `NextResponse.json(undefined)` escreve o texto
         "undefined" no corpo, que estoura no parse do navegador — entao vira
         um objeto de verdade. */
      NextResponse.json(r.dados ?? { ok: true }, { status })
    : /*
       * O corpo CRU da api quando ele existe, e nao so codigo e mensagem.
       *
       * E o que faz a recusa de arquivo chegar na tela com a linha do problema
       * (`fields`), em vez de virar "arquivo invalido" — a mesma razao pela
       * qual a tela de clientes recebe os candidatos a duplicata.
       */
      NextResponse.json(r.corpo ?? { error: { code: r.code, message: r.message } }, {
        status: r.status,
      })
}

/** O corpo JSON do pedido, ou vazio — corpo malformado nao derruba o handler. */
export async function corpoDe(request: Request): Promise<Record<string, unknown>> {
  return (await request.json().catch(() => ({}))) as Record<string, unknown>
}

/**
 * Encaminhamento para uma resposta que NAO e JSON — exportar em CSV/PDF.
 *
 * `encaminhar` sempre le `resposta.json()`; um CSV quebraria ali antes de
 * chegar ao navegador. Erro ainda vira um envelope JSON (o handler de erro do
 * fetch da tela sabe ler isso), so o SUCESSO que muda de forma.
 */
export async function encaminharArquivo(
  caminho: string,
  method: 'GET' | 'POST' = 'GET',
): Promise<NextResponse> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value
  if (token === undefined) return semSessao()

  const r = await chamarApiArquivo(caminho, token, method)

  if (!r.ok) {
    return NextResponse.json(
      { error: { code: 'EXPORT_FAILED', message: r.message } },
      { status: r.status },
    )
  }

  const headers = new Headers({ 'content-type': 'application/octet-stream' })
  for (const nome of CABECALHOS_DO_ARQUIVO) {
    const valor = r.cabecalhos.get(nome)
    if (valor !== null) headers.set(nome, valor)
  }
  return new NextResponse(r.corpo, { status: 200, headers })
}

/**
 * O que atravessa junto com o arquivo. Lista fechada: repassar tudo mandaria ao
 * navegador cabecalho que so vale entre o BFF e a api.
 *
 * `content-length` fica de fora: o `fetch` ja entrega o corpo descomprimido, e o
 * tamanho que a api declarou pode nao ser mais o que vai sair.
 */
const CABECALHOS_DO_ARQUIVO = [
  'content-type',
  'content-disposition',
  'cache-control',
  'content-security-policy',
  'x-content-type-options',
  'x-exportacao-conteudo',
]

/**
 * O caminho inverso: o corpo do pedido e um arquivo, e a resposta e JSON —
 * NR-285. Quem confere tipo e tamanho e a api.
 */
export async function encaminharEnvio(caminho: string, request: Request): Promise<NextResponse> {
  return encaminhar(caminho, {
    method: 'POST',
    body: await request.arrayBuffer(),
    headers: { 'content-type': request.headers.get('content-type') ?? 'application/octet-stream' },
    /* O servidor grava em disco, que na VPS e lento. */
    timeoutMs: 30_000,
  })
}
