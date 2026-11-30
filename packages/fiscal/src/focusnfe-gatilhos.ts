import { ErroDeIntegracao } from '@na-regua/contracts'
import { criarChamadaFocus } from './focusnfe-http.js'
import { type AmbienteFocusNfe, FOCUS_NFE_URLS } from './focusnfe-issuer.js'

/**
 * Gatilhos (webhooks) da Focus NFe — NR-245. Documentacao em
 * `docs/assets/focus-nfse-nacional/webhooks.md` e `criar_webhook.md`.
 *
 * A Focus faz `POST` do JSON da nota para a URL cadastrada quando o estado dela
 * muda, e reenvia em 1 min, 30 min, 1 h, 3 h e 24 h se a resposta nao for 2xx.
 *
 * O gatilho e cadastrado com o token de EMISSAO da empresa — o mesmo que envia
 * a nota — e vale para o ambiente desse token: homologacao e producao sao
 * servidores diferentes, cada um com os seus gatilhos.
 *
 * O cabecalho `authorization` que a Focus repete em cada aviso e o que prova,
 * do nosso lado, que o aviso veio dela. Quem decide o valor e quem chama.
 */
export type GatilhosFocus = {
  /** Cadastra o gatilho da NFS-e nacional (`nfsen`). Devolve o id que a Focus deu. */
  criarNfsen(pedido: {
    readonly token: string
    readonly cnpj: string
    readonly url: string
    readonly autorizacao: string
  }): Promise<string>
}

export type GatilhosFocusOptions = {
  readonly ambiente: AmbienteFocusNfe
  readonly fetch?: typeof globalThis.fetch
  readonly timeoutMs?: number
}

export function criarGatilhosFocus(opcoes: GatilhosFocusOptions): GatilhosFocus {
  const chamar = criarChamadaFocus({
    base: FOCUS_NFE_URLS[opcoes.ambiente],
    ...(opcoes.fetch === undefined ? {} : { fetch: opcoes.fetch }),
    timeoutMs: opcoes.timeoutMs ?? 20_000,
  })

  return {
    async criarNfsen(pedido) {
      const r = await chamar('/hooks', {
        method: 'POST',
        token: pedido.token,
        body: {
          cnpj: pedido.cnpj.replace(/\D/g, ''),
          event: 'nfsen',
          url: pedido.url,
          authorization: pedido.autorizacao,
          /* Explicito, e nao o padrao da Focus: a rota confere este cabecalho,
             e um padrao que mudasse do outro lado calaria todo aviso. */
          authorization_header: 'Authorization',
        },
      })

      const id = r.corpo.id
      if (r.status < 200 || r.status >= 300 || typeof id !== 'string' || id === '') {
        /* O corpo da recusa nao leva o `authorization` de volta — so `codigo`
           e `mensagem` —, mas o da criacao leva. Nao vai para o log. */
        const mensagem = typeof r.corpo.mensagem === 'string' ? r.corpo.mensagem : undefined
        throw new ErroDeIntegracao(
          `Focus NFe recusou o gatilho da NFS-e (${r.status})${mensagem === undefined ? '' : `: ${mensagem}`}.`,
          {
            provedor: 'focusnfe',
            operacao: 'POST /hooks',
            status: r.status,
            resposta: '(corpo omitido: pode conter o segredo do gatilho)',
          },
        )
      }
      return id
    },
  }
}

/** Falso para teste e desenvolvimento: guarda o que pediram e devolve ids fixos. */
export function criarGatilhosFocusFalso(): GatilhosFocus & {
  readonly criados: ReadonlyArray<{ cnpj: string; url: string; autorizacao: string }>
} {
  const criados: Array<{ cnpj: string; url: string; autorizacao: string }> = []
  return {
    criados,
    async criarNfsen(pedido) {
      criados.push({ cnpj: pedido.cnpj, url: pedido.url, autorizacao: pedido.autorizacao })
      return `gatilho-${criados.length}`
    },
  }
}
