/**
 * O vigia da producao — RNF-009, RNF-061, NR-269.
 *
 * Roda no GitHub, FORA da VPS, e confere o que o cliente encontraria: o site
 * abre, a api responde, o certificado vale, o worker trabalha. Um aviso que
 * morasse na propria VPS morreria junto com ela; um que dependesse do nosso
 * e-mail teria ficado mudo nas semanas em que a senha do Gmail esteve recusada.
 *
 * Quem avisa e o Discord do time, na queda e na volta (NR-405), e o GitHub: a
 * execucao falha, e ele manda e-mail a quem cuida do workflow. Nada vira issue
 * nem comentario, e o log nao leva segredo: o repositorio e publico.
 *
 *   node scripts/vigia.mjs https://eibuddy.com.br https://api.eibuddy.com.br
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import tls from 'node:tls'
import { pathToFileURL } from 'node:url'
import { enderecoDoDiscord, enviarAoDiscord } from './avisar-discord.mjs'

/** O Caddy renova com 30 dias de antecedencia: abaixo de 14, ele parou de renovar. */
export const DIAS_DE_CERTIFICADO = 14
/** Mais lento que isto, para quem esta no balcao, ja e fora do ar. */
export const LIMITE_MS = 10_000
/** Um deploy reinicia o worker. A api guarda a leitura das filas por 30 s. */
const PAUSA_PARA_CONFIRMAR_MS = 45_000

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
    if (c.checks?.database?.ok === false) erro('Banco fora do ar', 'A api não fala com o Postgres.')
    if (c.checks?.redis?.ok === false) {
      erro('Redis fora do ar', 'Nota fiscal, cobrança e login limitado dependem dele.')
    }
    if (api.status !== 200 && achados.every((a) => a.nivel !== 'erro')) {
      erro('Api com problema', descrever(api))
    }
    if (api.ms > LIMITE_MS) aviso('Api lenta', `Respondeu em ${segundos(api.ms)}.`)
    if (c.worker === 'parado') {
      erro('Worker parado', 'Nota fiscal e varredura da mensalidade não andam até ele voltar.')
    }
    if (c.filas === 'atrasadas') erro('Fila atrasada', 'Há pedido esperando há mais de 5 minutos.')
    if (c.filas === 'falhando') {
      aviso('Falha na fila', 'Um pedido falhou de vez na última hora. Veja o Diagnostico — VPS.')
    }
    if (c.erros === 'alta') erro('Muitos erros', 'Mais de 2% das respostas da api são erro 5xx.')
    if (c.email === 'log') {
      aviso('E-mail desligado', 'O servidor não manda e-mail: falta o secret SMTP_PASSWORD.')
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
  r.status === null ? `Não respondeu (${r.motivo}).` : `Respondeu HTTP ${r.status}.`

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

/** A taxa de erro quem avisa e a propria api: a janela dela e menor que o intervalo daqui. */
const AVISADOS_POR_OUTRO = new Set(['Muitos erros'])

/** Certificado tem um problema por endereco; os outros, um por titulo. */
const chaveDe = ({ titulo, detalhe }) =>
  titulo === 'Certificado vencendo' ? `${titulo}: ${detalhe.split(':')[0]}` : titulo

/**
 * Se deu para medir. Com a api fora nao se sabe do worker: um problema que ja
 * estava aberto continua aberto, em vez de aparecer como resolvido.
 */
function foiMedido(chave, { api, certificados }) {
  const c = api.corpo
  if (chave === 'Site fora do ar' || chave === 'Api fora do ar') return true
  if (chave === 'Api com problema') return api.status === 200
  if (chave === 'Banco fora do ar') return c?.checks?.database !== undefined
  if (chave === 'Redis fora do ar') return c?.checks?.redis !== undefined
  if (chave === 'Worker parado') return ['ok', 'parado'].includes(c?.worker)
  if (chave === 'Fila atrasada') return ['ok', 'atrasadas', 'falhando'].includes(c?.filas)
  return certificados.some(({ host, dias }) => chave.endsWith(`: ${host}`) && dias !== null)
}

/** O que mudou desde a ultima volta. `estado` e `{ [chave]: { desde } }`. */
export function comparar(medido, estado, agora) {
  const abertos = avaliar(medido)
    .filter((a) => a.nivel === 'erro' && !AVISADOS_POR_OUTRO.has(a.titulo))
    .map((a) => ({ ...a, chave: chaveDe(a) }))
  const chaves = new Set(abertos.map((a) => a.chave))
  const novos = abertos.filter((a) => estado[a.chave] === undefined)
  const resolvidos = Object.keys(estado)
    .filter((chave) => !chaves.has(chave) && foiMedido(chave, medido))
    .map((chave) => ({ chave, minutos: Math.round((agora - estado[chave].desde) / 60_000) }))

  const proximo = { ...estado }
  for (const { chave } of resolvidos) delete proximo[chave]
  for (const { chave } of novos) proximo[chave] = { desde: agora }
  return { novos, resolvidos, proximo }
}

export function textoDoAviso({ novos, resolvidos }, links) {
  const quedas = novos.map((a) => `- ${a.titulo}: ${a.detalhe}`)
  const voltas = resolvidos.map((r) => `- ${r.chave} (durou cerca de ${r.minutos} min)`)
  return [
    ...(quedas.length === 0 ? [] : ['**Problema na produção**', ...quedas]),
    ...(voltas.length === 0 ? [] : ['**Resolvido na produção**', ...voltas]),
    '',
    ...links.map((link) => `<${link}>`),
  ].join('\n')
}

async function medir([site, api], { buscar, esperar, validade }) {
  const hosts = [new URL(site).hostname, new URL(api).hostname]
  const [doSite, daApi, ...dias] = await Promise.all([
    perguntar(site, { buscar, esperar }),
    perguntar(`${api}/health`, { json: true, buscar, esperar }),
    ...hosts.map((h) => validade(h)),
  ])
  return {
    site: doSite,
    api: daApi,
    certificados: hosts.map((host, i) => ({ host, dias: dias[i] })),
  }
}

const soOProcessamentoParou = ({ api }) =>
  api.status === 200 && (api.corpo?.worker === 'parado' || api.corpo?.filas === 'atrasadas')

/** Uma volta inteira. Devolve o codigo de saida e se o estado precisa ser guardado. */
export async function vigiar(
  enderecos,
  {
    webhook,
    links = [],
    estado = {},
    buscar = fetch,
    esperar = dormir,
    validade = validadeDoCertificado,
    agora = Date.now,
    escrever = console.log,
  } = {},
) {
  let medido = await medir(enderecos, { buscar, esperar, validade })
  if (soOProcessamentoParou(medido)) {
    await esperar(PAUSA_PARA_CONFIRMAR_MS)
    medido = await medir(enderecos, { buscar, esperar, validade })
  }

  const achados = avaliar(medido)
  for (const a of achados) {
    escrever(`::${a.nivel === 'erro' ? 'error' : 'warning'} title=${a.titulo}::${a.detalhe}`)
  }
  if (achados.length === 0) escrever('Tudo no ar.')
  const codigo = achados.some((a) => a.nivel === 'erro') ? 1 : 0

  const mudanca = comparar(medido, estado, agora())
  const semNovidade = mudanca.novos.length === 0 && mudanca.resolvidos.length === 0
  if (webhook === undefined || semNovidade) return { codigo, estado, mudou: false }

  const envio = await enviarAoDiscord(webhook, textoDoAviso(mudanca, links), { esperar })
  if (envio.entregue) return { codigo, estado: mudanca.proximo, mudou: true }
  /* Estado como estava: a proxima volta ve a mesma novidade e tenta de novo. */
  escrever(`::warning title=Aviso nao chegou ao Discord::${envio.motivo}`)
  return { codigo, estado, mudou: false }
}

/** Sem estado, ou com ele quebrado, avisa de novo: aviso a mais e melhor que a menos. */
export function lerEstado(texto) {
  const lido = lerJson(texto)
  if (typeof lido !== 'object' || lido === null || Array.isArray(lido)) return {}
  return Object.fromEntries(Object.entries(lido).filter(([, v]) => typeof v?.desde === 'number'))
}

function lerArquivo(caminho) {
  try {
    return readFileSync(caminho, 'utf8')
  } catch {
    return ''
  }
}

async function principal(enderecos, ambiente = process.env) {
  const arquivo = ambiente.VIGIA_ESTADO
  const informado = ambiente.DISCORD_ALERTS_WEBHOOK_URL?.trim() || undefined
  const webhook = enderecoDoDiscord(informado)
  if (informado !== undefined && webhook === undefined) {
    console.log(
      '::warning title=Discord mal configurado::O secret DISCORD_ALERTS_WEBHOOK_URL nao tem a forma https://discord.com/api/webhooks/ID/TOKEN',
    )
  }
  const execucao = ambiente.GITHUB_RUN_ID
    ? [
        `${ambiente.GITHUB_SERVER_URL}/${ambiente.GITHUB_REPOSITORY}/actions/runs/${ambiente.GITHUB_RUN_ID}`,
      ]
    : []

  if (ambiente.VIGIA_TESTAR_CANAL === 'true') {
    const envio =
      webhook === undefined
        ? { entregue: false, motivo: 'sem endereco valido' }
        : await enviarAoDiscord(webhook, '**Teste do canal de alertas**\nEstá funcionando.')
    console.log(
      envio.entregue
        ? 'Teste entregue no Discord.'
        : `::error::Teste nao entregue: ${envio.motivo}`,
    )
    if (!envio.entregue) process.exitCode = 1
    return
  }

  const { codigo, estado, mudou } = await vigiar(enderecos, {
    webhook,
    links: [`${enderecos[1]}/health`, ...execucao],
    estado: arquivo === undefined ? {} : lerEstado(lerArquivo(arquivo)),
  })
  if (mudou && arquivo !== undefined) {
    mkdirSync(dirname(arquivo), { recursive: true })
    writeFileSync(arquivo, JSON.stringify(estado))
    if (ambiente.GITHUB_OUTPUT) appendFileSync(ambiente.GITHUB_OUTPUT, 'mudou=sim\n')
  }
  process.exitCode = codigo
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await principal(process.argv.slice(2))
}
