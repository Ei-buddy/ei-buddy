import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { textoDaPagina } from './texto-da-pagina.js'

/**
 * O portao dos operadores — NR-302, RNF-036.
 *
 * Irmao do `cookies.test.ts`: le as dependencias e os enderecos que o codigo do
 * monorepo usa de verdade, e reprova o PR que mandar dado a um terceiro que a
 * politica nao cita.
 *
 * Endereco desconhecido REPROVA: quem acrescenta um provedor tem de dizer aqui
 * o que ele e. Dependencia so e reconhecida pelos padroes abaixo — um SDK fora
 * deles, e sem endereco no codigo, passa sem ser visto.
 */

type Operador = {
  readonly nome: string
  readonly hosts?: RegExp
  readonly dependencias?: RegExp
}

const OPERADORES: readonly Operador[] = [
  { nome: 'Sentry', hosts: /(^|\.)sentry\.io$/, dependencias: /^@sentry\// },
  { nome: 'PostHog', hosts: /(^|\.)posthog\.com$/, dependencias: /^(posthog(-|$)|@posthog\/)/ },
  { nome: 'Discord', hosts: /(^|\.)discord(app)?\.com$/, dependencias: /^(discord|@discordjs\/)/ },
  { nome: 'Asaas', hosts: /(^|\.)asaas\.com$/ },
  {
    nome: 'OpenAI',
    hosts: /(^|\.)openai\.com$/,
    dependencias: /^(openai$|@ai-sdk\/openai)/,
  },
  { nome: 'Meta', hosts: /(^|\.)facebook\.com$/ },
  { nome: 'Focus NFe', hosts: /(^|\.)focusnfe\.com\.br$/ },
  { nome: 'BrasilAPI', hosts: /(^|\.)brasilapi\.com\.br$/ },
  { nome: 'Nominatim', hosts: /^nominatim\.openstreetmap\.org$/ },
  { nome: 'envio de e-mail', dependencias: /^(nodemailer|resend|@sendgrid\/)/ },
  { nome: 'Anthropic', hosts: /(^|\.)anthropic\.com$/, dependencias: /^@(ai-sdk\/)?anthropic/ },
  { nome: 'Google', hosts: /(^|\.)google(apis|-analytics|tagmanager)?\.com$/ },
  { nome: 'Firebase', dependencias: /^(firebase|@react-native-firebase\/)/ },
  { nome: 'Stripe', dependencias: /^(stripe$|@stripe\/)/ },
  { nome: 'Twilio', dependencias: /^twilio$/ },
  { nome: 'Mixpanel', dependencias: /mixpanel/ },
  { nome: 'Amplitude', dependencias: /^@amplitude\// },
  { nome: 'Segment', dependencias: /^@segment\// },
  { nome: 'Datadog', dependencias: /^(dd-trace$|@datadog\/)/ },
  { nome: 'New Relic', dependencias: /^newrelic$/ },
  { nome: 'Bugsnag', dependencias: /^@bugsnag\// },
]

/**
 * Lacuna anterior a NR-302: ja usados e ainda nao nomeados na politica. A spec
 * 014 deixa o preenchimento na DEC-016, e cada um tem de estar escrito la.
 * Operador novo NAO entra aqui: entra na politica.
 */
const PENDENTES_NA_DEC_016 = [
  'Asaas',
  'OpenAI',
  'Meta',
  'Focus NFe',
  'BrasilAPI',
  'Nominatim',
  'envio de e-mail',
]

/**
 * Canal interno do time, e nao fornecedor que trata dado da lojista: recebe
 * alerta tecnico com id interno de loja e de usuario, sem nome, contato nem valor
 * (`alert-message.ts`, com teste que varre a mensagem) — NR-305.
 *
 * Id interno ainda aponta para alguem dentro da EiBuddy, entao a duvida fica
 * escrita na DEC-016 para o juridico.
 */
const CANAIS_INTERNOS = ['Discord']

/** Enderecos que nao recebem dado nosso: os proprios, os ficticios e links que a pessoa abre. */
const NAO_SAO_OPERADORES =
  /^(localhost|127\.0\.0\.1|example\.com|wa\.me|(web|chat)\.whatsapp\.com|(.+\.)?eibuddy\.com\.br|.+\.(local|invalid))$/

const RAIZ = fileURLToPath(new URL('../../../../../', import.meta.url))

const pacotes = ['apps', 'packages'].flatMap((grupo) =>
  readdirSync(join(RAIZ, grupo))
    .map((nome) => join(RAIZ, grupo, nome))
    .filter((pasta) => existsSync(join(pasta, 'package.json'))),
)

function arquivosDeCodigo(pasta: string): string[] {
  if (!existsSync(pasta)) return []

  return readdirSync(pasta).flatMap((nome) => {
    if (['node_modules', 'e2e', 'test'].includes(nome) || nome.startsWith('.')) return []

    const caminho = join(pasta, nome)
    if (statSync(caminho).isDirectory()) return arquivosDeCodigo(caminho)
    return /\.[cm]?[jt]sx?$/.test(nome) && !/\.test\./.test(nome) ? [caminho] : []
  })
}

/** So o que esta em texto do codigo: comentario com link de documentacao nao conta. */
function hostsNoCodigo(codigo: string, nomeDoArquivo: string): string[] {
  const arvore = ts.createSourceFile(nomeDoArquivo, codigo, ts.ScriptTarget.Latest, true)
  const hosts: string[] = []

  const visitar = (no: ts.Node): void => {
    if (ts.isStringLiteralLike(no) || ts.isTemplateHead(no) || ts.isJsxText(no)) {
      for (const achado of no.text.matchAll(
        /(?:https?|wss?):\/\/(?:[^\s/@]+@)?([a-z0-9-]+(?:\.[a-z0-9-]+)*)/gi,
      )) {
        hosts.push(achado[1]!.toLowerCase())
      }
    }
    ts.forEachChild(no, visitar)
  }
  visitar(arvore)

  return hosts
}

const dependencias = pacotes.flatMap((pasta) => {
  const manifesto = JSON.parse(readFileSync(join(pasta, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  return Object.keys(manifesto.dependencies ?? {})
})

const hosts = pacotes
  .flatMap((pasta) => [join(pasta, 'src'), join(pasta, 'app')])
  .flatMap(arquivosDeCodigo)
  .flatMap((caminho) => hostsNoCodigo(readFileSync(caminho, 'utf8'), relative(RAIZ, caminho)))

function operadoresUsados(nomes: readonly string[], enderecos: readonly string[]): string[] {
  return OPERADORES.filter(
    (operador) =>
      nomes.some((nome) => operador.dependencias?.test(nome)) ||
      enderecos.some((host) => operador.hosts?.test(host)),
  ).map((operador) => operador.nome)
}

function operadoresNaoCitados(usados: readonly string[], politica: string): string[] {
  return usados.filter(
    (nome) =>
      !PENDENTES_NA_DEC_016.includes(nome) &&
      !CANAIS_INTERNOS.includes(nome) &&
      !politica.includes(nome),
  )
}

const hostsSemClassificacao = (enderecos: readonly string[]): string[] => [
  ...new Set(
    enderecos.filter(
      (host) => !NAO_SAO_OPERADORES.test(host) && !OPERADORES.some((o) => o.hosts?.test(host)),
    ),
  ),
]

const politica = textoDaPagina()
const usados = operadoresUsados(dependencias, hosts)

describe('a varredura enxerga o codigo', () => {
  it('acha dependencias e enderecos de outros pacotes', () => {
    expect(dependencias).toContain('fastify')
    expect(usados).toEqual(expect.arrayContaining(['Asaas', 'Meta', 'BrasilAPI', 'Discord']))
  })

  it('le endereco em texto e ignora o de comentario', () => {
    const codigo = '// https://comentario.com\nconst a = `https://eu.i.posthog.com/${caminho}`'

    expect(hostsNoCodigo(codigo, 'exemplo.ts')).toEqual(['eu.i.posthog.com'])
  })

  /* Um DSN traz a chave antes do `@`: o host e o que vem depois. */
  it('acha o host de um endereco com credencial', () => {
    const codigo = "const dsn = 'https://chave@o0.ingest.de.sentry.io/1'"

    expect(hostsNoCodigo(codigo, 'exemplo.ts')).toEqual(['o0.ingest.de.sentry.io'])
  })
})

describe('todo operador usado pelo codigo esta na politica — RNF-036', () => {
  it('nenhum operador usado ficou de fora', () => {
    expect(operadoresNaoCitados(usados, politica)).toEqual([])
  })

  it('nenhum endereco externo ficou sem classificacao', () => {
    expect(hostsSemClassificacao(hosts)).toEqual([])
  })

  it('cada lacuna e cada canal interno esta escrito na DEC-016', () => {
    const decisoes = readFileSync(join(RAIZ, 'docs/decisoes/README.md'), 'utf8')
    const dec016 = decisoes.split('### DEC-016')[1]?.split('\n### ')[0] ?? ''

    const citados = [...PENDENTES_NA_DEC_016, ...CANAIS_INTERNOS]
    expect(citados.filter((nome) => !dec016.includes(nome))).toEqual([])
  })
})

/* O portao precisa reprovar quando deve: aqui ele recebe o que o codigo passaria a ter. */
describe('o portao reprova', () => {
  it.each([
    ['dependencia do Sentry', ['@sentry/node'], [], 'Sentry'],
    ['dependencia do PostHog', ['posthog-node'], [], 'PostHog'],
    ['endereco do PostHog', [], ['eu.i.posthog.com'], 'PostHog'],
    ['SDK de outro medidor', ['mixpanel-browser'], [], 'Mixpanel'],
  ])('%s sem citacao na politica', (_, nomes, enderecos, operador) => {
    const politicaSemOperador = politica.replaceAll(operador, '')

    expect(operadoresNaoCitados(operadoresUsados(nomes, enderecos), politicaSemOperador)).toEqual([
      operador,
    ])
  })

  it('endereco que ninguem classificou', () => {
    expect(hostsSemClassificacao(['api.provedor-novo.com'])).toEqual(['api.provedor-novo.com'])
  })
})
