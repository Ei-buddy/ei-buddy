/**
 * O canal do time no Discord, para quem roda FORA da VPS — NR-305.
 *
 * E a versao sem dependencia de `packages/observability/src/alerts/discord-channel.ts`:
 * o vigia baixa so a pasta `scripts` e nao instala pacote nenhum.
 *
 * O endereco e o segredo, e o log do GitHub Actions e publico: nada aqui devolve
 * a mensagem de um erro do `fetch`, que pode trazer a URL.
 */
const ENDERECO = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/
const TEMPO_LIMITE_MS = 10_000
const ESPERAS_MS = [2_000, 10_000]
const ESPERA_MAXIMA_MS = 20_000
/** Um link nosso nao precisa virar cartao no canal. */
const SEM_CARTAO = 1 << 2

/** O endereco, se for mesmo do Discord; `undefined` se nao. */
export function enderecoDoDiscord(valor) {
  return valor !== undefined && ENDERECO.test(valor) ? valor : undefined
}

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms))

export async function enviarAoDiscord(webhook, texto, { esperar = dormir } = {}) {
  const corpo = JSON.stringify({
    content: texto.slice(0, 2_000),
    flags: SEM_CARTAO,
    allowed_mentions: { parse: [] },
  })
  let motivo
  for (const espera of [...ESPERAS_MS, undefined]) {
    let pedida = 0
    try {
      const r = await fetch(`${webhook}?wait=true`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: corpo,
        redirect: 'error',
        signal: AbortSignal.timeout(TEMPO_LIMITE_MS),
      })
      await r.body?.cancel()
      if (r.ok) return { entregue: true }
      motivo = `HTTP ${r.status}`
      /* Webhook apagado ou texto recusado: insistir nao muda nada. */
      if (r.status !== 429 && r.status < 500) break
      pedida = Number(r.headers.get('retry-after')) * 1_000 || 0
    } catch (e) {
      const codigo = String(e?.cause?.code ?? e?.name)
      motivo = /^[A-Za-z_]{1,40}$/.test(codigo) ? codigo : 'falha de rede'
    }
    if (espera !== undefined) await esperar(Math.min(pedida || espera, ESPERA_MAXIMA_MS))
  }
  return { entregue: false, motivo }
}
