/**
 * O vigia da producao — RNF-009, RNF-061, NR-269.
 *
 * Roda no GitHub, FORA da VPS, e confere o que o cliente encontraria: o site
 * abre, a api responde, o certificado vale, o worker trabalha. Um aviso que
 * morasse na propria VPS morreria junto com ela; um que dependesse do nosso
 * e-mail teria ficado mudo nas semanas em que a senha do Gmail esteve recusada.
 *
 * Quem avisa e o GitHub: a execucao falha, e ele manda e-mail a quem cuida do
 * workflow. Nada vira issue nem comentario, porque o repositorio e publico.
 *
 *   node scripts/vigia.mjs https://eibuddy.com.br https://api.eibuddy.com.br
 */
import tls from 'node:tls'
import { pathToFileURL } from 'node:url'

/** O Caddy renova com 30 dias de antecedencia: abaixo de 14, ele parou de renovar. */
export const DIAS_DE_CERTIFICADO = 14
/** Mais lento que isto, para quem esta no balcao, ja e fora do ar. */
export const LIMITE_MS = 10_000

/**
 * O que ha de errado, em frases. Pura: recebe o que foi medido.
 *
 * `erro` derruba a execucao; `aviso` so aparece. Fora do ar e erro; fila com
 * falha na ultima hora e aviso, porque o lojista ja leu o motivo na tela.
 */
export function avaliar({ site, api, certificados }) {
  const achados = []
  const erro = (titulo, detalhe) => achados.push({ nivel: 'erro', titulo, detalhe })
  const aviso = (titulo, detalhe) => achados.push({ nivel: 'aviso', titulo, detalhe })

  if (site.status !== 200) erro('Site fora do ar', descrever(site))
  else if (site.ms > LIMITE_MS) aviso('Site lento', `Respondeu em ${segundos(site.ms)}.`)

  if (api.corpo === undefined) {
    erro('Api fora do ar', descrever(api))
  } else {
    const c = api.corpo
    if (c.checks?.database?.ok === false) erro('Banco fora do ar', 'A api nao fala com o Postgres.')
    if (c.checks?.redis?.ok === false) {
      erro('Redis fora do ar', 'Nota fiscal, cobranca e login limitado dependem dele.')
    }
    if (api.status !== 200 && achados.every((a) => a.nivel !== 'erro')) {
      erro('Api com problema', descrever(api))
    }
    if (api.ms > LIMITE_MS) aviso('Api lenta', `Respondeu em ${segundos(api.ms)}.`)
    if (c.worker === 'parado') {
      erro('Worker parado', 'Nota fiscal e varredura da mensalidade nao andam ate ele voltar.')
    }
    if (c.filas === 'atrasadas') erro('Fila atrasada', 'Ha pedido esperando ha mais de 5 minutos.')
    if (c.filas === 'falhando') {
      aviso('Falha na fila', 'Um pedido falhou de vez na ultima hora. Veja o Diagnostico — VPS.')
    }
    if (c.erros === 'alta') erro('Muitos erros', 'Mais de 2% das respostas da api sao erro 5xx.')
    if (c.email === 'log') {
      aviso('E-mail desligado', 'O servidor nao manda e-mail: falta o secret SMTP_PASSWORD.')
    }
  }

  for (const { host, dias } of certificados) {
    if (dias !== null && dias < DIAS_DE_CERTIFICADO) {
      erro('Certificado vencendo', `${host}: ${Math.max(0, Math.floor(dias))} dia(s) de validade.`)
    }
  }
  return achados
}

const segundos = (ms) => `${(ms / 1000).toFixed(1)} s`
const descrever = (r) =>
  r.status === null ? `Nao respondeu (${r.motivo}).` : `Respondeu HTTP ${r.status}.`

/**
 * Pergunta ate tres vezes antes de acreditar que caiu: um deploy reinicia a api
 * por alguns segundos, e a rede do GitHub tambem falha.
 */
export async function perguntar(
  url,
  { json = false, buscar = fetch, esperar = dormir, tentativas = 3 } = {},
) {
  let ultima
  for (let i = 0; i < tentativas; i += 1) {
    if (i > 0) await esperar(20_000)
    const inicio = Date.now()
    try {
      const r = await buscar(url, { signal: AbortSignal.timeout(20_000), redirect: 'follow' })
      const texto = await r.text()
      ultima = { status: r.status, ms: Date.now() - inicio }
      if (json) ultima.corpo = lerJson(texto)
      if (r.status === 200) return ultima
    } catch (e) {
      ultima = {
        status: null,
        ms: Date.now() - inicio,
        motivo: e?.cause?.code ?? e?.name ?? 'erro',
      }
    }
  }
  return ultima
}

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms))

function lerJson(texto) {
  try {
    return JSON.parse(texto)
  } catch {
    return undefined
  }
}

/** Dias de validade do certificado. `null` quando nao deu para ler. */
export function validadeDoCertificado(host, porta = 443) {
  return new Promise((ok) => {
    const s = tls.connect({ host, port: porta, servername: host, timeout: 15_000 }, () => {
      const ate = Date.parse(s.getPeerCertificate().valid_to)
      s.end()
      ok(Number.isNaN(ate) ? null : (ate - Date.now()) / 86_400_000)
    })
    const desistir = () => {
      s.destroy()
      ok(null)
    }
    s.on('error', desistir)
    s.on('timeout', desistir)
  })
}

async function principal([site, api]) {
  const hosts = [new URL(site).hostname, new URL(api).hostname]
  const [doSite, daApi, ...dias] = await Promise.all([
    perguntar(site),
    perguntar(`${api}/health`, { json: true }),
    ...hosts.map((h) => validadeDoCertificado(h)),
  ])
  const achados = avaliar({
    site: doSite,
    api: daApi,
    certificados: hosts.map((host, i) => ({ host, dias: dias[i] })),
  })
  for (const a of achados) {
    console.log(`::${a.nivel === 'erro' ? 'error' : 'warning'} title=${a.titulo}::${a.detalhe}`)
  }
  if (achados.length === 0) console.log('Tudo no ar.')
  process.exitCode = achados.some((a) => a.nivel === 'erro') ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await principal(process.argv.slice(2))
}
