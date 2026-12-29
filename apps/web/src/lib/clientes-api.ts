/**
 * ============================================================================
 * PONTOS DE INTEGRACAO — MODULO DE CLIENTES
 * ============================================================================
 *
 *  | Funcao             | Endpoint esperado             | Disparo             |
 *  |--------------------|-------------------------------|---------------------|
 *  | buscarCpf          | GET  /pessoas/cpf/:cpf        | botao "Buscar dados"|
 *  | salvarCliente      | POST/PUT /clientes[/:id]      | submit do form      |
 *  | confirmarImportacao| POST /clientes/importar       | confirmacao da previa|
 *
 * SOBRE A CONSULTA DE CPF: diferente do CNPJ, dado de CPF nao e publico.
 * A consulta so pode existir se houver base contratada e base legal (LGPD)
 * para isso, e deve ficar no backend com registro de quem consultou o que.
 * O front apenas oferece o botao — se o backend responder 403, a tela trata
 * como "consulta indisponivel" e o cadastro segue manual.
 */

import { bffFetch } from './bff-fetch'
import { descreverUltimaCobranca, type UltimaCobranca } from './cobranca-api'
import { diaDe } from './format'
import { pedir, type Resultado } from './http'
import { centavosDoTexto } from './valor'
import type { LinhaRecusada, ResultadoDaImportacao } from './produtos-api'
import type { Cliente } from './types'

/* -------------------------------------------------------------------------- */
/* Consulta de CPF                                                            */
/* -------------------------------------------------------------------------- */

export type CpfResult =
  { ok: true; nome: string } | { ok: false; error: string; indisponivel?: boolean }

/**
 * Consulta de CPF — sempre indisponivel, de proposito.
 *
 * Diferente do CNPJ, dado de CPF nao e publico: so existe com base contratada
 * e base legal (LGPD), e nenhuma das duas existe hoje. A tela diz isso e o
 * cadastro segue manual. Antes esta funcao devolvia nomes ficticios ("Joana
 * Ribeiro") para dois CPFs de exemplo, como se a consulta existisse.
 */
export async function buscarCpf(cpf: string): Promise<CpfResult> {
  if (cpf.replace(/\D/g, '').length !== 11) {
    return { ok: false, error: 'Informe o CPF completo antes de buscar.' }
  }
  return {
    ok: false,
    error: 'Consulta de CPF indisponível. Preencha o nome manualmente.',
    indisponivel: true,
  }
}

/* -------------------------------------------------------------------------- */
/* Gravacao                                                                   */
/* -------------------------------------------------------------------------- */

export type DadosCliente = {
  id?: string
  tipoPessoa: 'fisica' | 'juridica'
  documento: string
  nome: string
  /** Obrigatorio quando `tipoPessoa` e `juridica` — o contrato recusa sem. */
  nomeFantasia: string
  ddd: string
  celular: string
  email: string
  /** Teto do fiado em reais, como digitado; vazio = sem fiado. */
  limiteFiado: string
  cep: string
  logradouro: string
  numero: string
  complemento: string
  bairro: string
  cidade: string
  uf: string
}

/** Cliente parecido, quando a api encontra telefone ou documento repetido. */
export type CandidatoCliente = {
  id: string
  name: string
  phone: string | null
  document: string | null
}

export type ResultadoSalvarCliente =
  | { ok: true; id: string }
  | { ok: false; error: string }
  /**
   * Duplicado NAO e erro — RF-010.
   *
   * A api devolve os candidatos em vez de recusar, porque a decisao de reusar o
   * existente e de quem esta no balcao, com o cliente na frente. Um terceiro
   * desfecho no tipo obriga a tela a tratar isso, em vez de mostrar "erro ao
   * salvar" para uma situacao que nao e erro.
   */
  | { ok: false; duplicados: CandidatoCliente[] }

/**
 * Monta o endereco para a api — ou nada, quando o formulario veio em branco.
 *
 * Campo vazio vira AUSENTE e nao `''`: o contrato valida CEP e UF por formato,
 * e uma string vazia seria recusada como "CEP invalido" por quem simplesmente
 * nao quis preencher. E `address` inteiro ausente e o que diz "nao informou",
 * em vez de sete campos vazios que parecem um endereco apagado.
 */
function enderecoParaApi(dados: DadosCliente): Record<string, string> | undefined {
  const campos = {
    zipCode: dados.cep.replace(/\D/g, ''),
    street: dados.logradouro.trim(),
    number: dados.numero.trim(),
    complement: dados.complemento.trim(),
    district: dados.bairro.trim(),
    city: dados.cidade.trim(),
    state: dados.uf.trim().toUpperCase(),
  }

  const preenchidos = Object.entries(campos).filter(([, v]) => v !== '')

  return preenchidos.length === 0 ? undefined : Object.fromEntries(preenchidos)
}

/**
 * Cadastra o cliente — RF-009, RF-010.
 *
 * O endereco vai junto desde a migration 0019. Antes dela nao havia coluna
 * para guardar: o formulario coletava CEP, logradouro, numero, bairro, cidade
 * e UF, e os sete campos eram descartados no caminho — o lojista digitava o
 * endereco e ele sumia sem nenhum aviso.
 */
/**
 * O limite do fiado como a api o quer. No cadastro, vazio nao vai (sem fiado);
 * na edicao, vazio vai como zero — e assim que se TIRA o fiado de alguem.
 */
function limiteParaApi(texto: string, editando: boolean): { walletLimitCents?: number } {
  const centavos = centavosDoTexto(texto)
  if (centavos !== null) return { walletLimitCents: centavos }
  return editando && texto.trim() === '' ? { walletLimitCents: 0 } : {}
}

export async function salvarCliente(
  dados: DadosCliente,
  /**
   * Segunda passada, depois de a pessoa ter visto os parecidos e decidido que
   * e outra pessoa — RF-010.
   *
   * Parametro proprio, e nao um `id` sintetico. As duas telas que chamam isto
   * mandavam `id: 'permitir-duplicado'` e `id: 'confirmado'` para ligar a
   * mesma coisa, e `id` significa "edite este cliente": quem lesse a chamada
   * entenderia o contrario do que ela faz. E o dia em que a edicao existir de
   * verdade, os dois usos colidem.
   */
  opcoes: { permitirDuplicado?: boolean } = {},
): Promise<ResultadoSalvarCliente> {
  const permitirDuplicado = opcoes.permitirDuplicado === true ? '?duplicado=permitir' : ''
  const address = enderecoParaApi(dados)

  let resposta: Response
  try {
    resposta = await bffFetch(`/api/clientes${permitirDuplicado}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        name: dados.nome,
        ...(dados.nomeFantasia ? { tradeName: dados.nomeFantasia } : {}),
        ...(dados.documento ? { document: dados.documento } : {}),
        ...(dados.celular ? { phone: `${dados.ddd}${dados.celular}`.replace(/\D/g, '') } : {}),
        ...(dados.email ? { email: dados.email } : {}),
        ...limiteParaApi(dados.limiteFiado, false),
        ...(address === undefined ? {} : { address }),
      }),
    })
  } catch {
    return { ok: false, error: 'Sem conexão. Verifique sua internet.' }
  }

  const corpo = (await resposta.json().catch(() => ({}))) as {
    id?: string
    candidates?: CandidatoCliente[]
    error?: { message?: string }
  }

  if (resposta.status === 409 && corpo.candidates !== undefined) {
    return { ok: false, duplicados: corpo.candidates }
  }

  if (!resposta.ok) {
    return { ok: false, error: corpo.error?.message ?? 'Não foi possível salvar. Tente de novo.' }
  }

  return { ok: true, id: corpo.id! }
}

/**
 * Edita o cadastro — RF-009.
 *
 * Manda a ficha inteira, e nao so o que mudou: a tela ja tem todos os campos
 * preenchidos (ela carregou o cliente para editar), entao calcular o diff aqui
 * seria trabalho para chegar ao mesmo lugar. Quem trata ausente como "nao
 * mexe" e o servidor — e por isso o verbo e `PATCH`.
 *
 * Campo apagado na tela vira campo AUSENTE, nao vazio: o contrato valida
 * formato, e `''` seria recusado como "e-mail invalido" de quem so quis
 * limpar. O efeito e que apagar nao apaga — fica como estava. Limpar campo
 * depende de o contrato aceitar `null`, que hoje ele nao aceita, nem para
 * cliente nem para empresa.
 */
export async function atualizarCliente(
  id: string,
  dados: DadosCliente,
): Promise<ResultadoSalvarCliente> {
  const address = enderecoParaApi(dados)

  const r = await pedir<{ id: string }>(`/api/clientes/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({
      ...(dados.nome ? { name: dados.nome } : {}),
      ...(dados.nomeFantasia ? { tradeName: dados.nomeFantasia } : {}),
      ...(dados.documento ? { document: dados.documento } : {}),
      ...(dados.celular ? { phone: `${dados.ddd}${dados.celular}`.replace(/\D/g, '') } : {}),
      ...(dados.email ? { email: dados.email } : {}),
      ...limiteParaApi(dados.limiteFiado, true),
      ...(address === undefined ? {} : { address }),
    }),
  })

  return r.ok ? { ok: true, id: r.dados.id } : { ok: false, error: r.erro }
}

/* -------------------------------------------------------------------------- */
/* Dados vinculados ao cliente (detalhe)                                      */
/* -------------------------------------------------------------------------- */

export type CompraCliente = {
  id: string
  numero: string
  data: string
  valor: number
  itens: number
  formaPagamento: string
}

export type PendenciaCliente = {
  id: string
  referente: string
  vencimento: string
  valor: number
  status: 'aberto' | 'vencido' | 'parcial'
  /** "Cobrado hoje às 14:32 pelo WhatsApp da loja". Nulo = nunca cobrado — RF-069. */
  ultimaCobranca: string | null
}

export type TipoDeContato = 'ligacao' | 'whatsapp' | 'visita' | 'observacao'

export type ContatoCliente = {
  id: string
  /** O dia do FATO, em AAAA-MM-DD. Nao e o dia do registro. */
  data: string
  tipo: TipoDeContato
  descricao: string
}

/**
 * O vocabulario da api e ingles; o da tela, portugues — NR-072.
 *
 * A traducao mora aqui e nao no componente porque ela e ida E volta: a lista
 * chega em ingles e o lancamento sai em ingles, e duas tabelas em lugares
 * diferentes divergiriam na primeira chave nova.
 */
const TIPO_DA_API: Record<string, TipoDeContato> = {
  call: 'ligacao',
  whatsapp: 'whatsapp',
  visit: 'visita',
  note: 'observacao',
}

const TIPO_PARA_API: Record<TipoDeContato, string> = {
  ligacao: 'call',
  whatsapp: 'whatsapp',
  visita: 'visit',
  observacao: 'note',
}

type ContatoDaApi = {
  id: string
  kind: string
  description: string
  happenedOn: string
}

const paraContato = (c: ContatoDaApi): ContatoCliente => ({
  id: c.id,
  data: c.happenedOn,
  /* Chave desconhecida vira "observacao" em vez de quebrar a ficha: a api pode
     ganhar um tipo novo (e-mail, balcao) antes de a tela aprender a desenha-lo,
     e uma lista que nao abre e pior que um rotulo generico. */
  tipo: TIPO_DA_API[c.kind] ?? 'observacao',
  descricao: c.description,
})

/**
 * Consentimento de WhatsApp — RF-016.
 *
 * Duas datas e nao um booleano: nulas as duas quer dizer NUNCA HOUVE
 * manifestacao, que e diferente de recusa. Uma exige pedir o aceite; a outra
 * proibe pedir de novo.
 */
export type ConsentimentoWhatsapp = {
  autorizouEm: string | null
  recusouEm: string | null
}

type ConsentimentoDaApi = { optedInAt: string | null; optedOutAt: string | null }

const paraConsentimento = (c: ConsentimentoDaApi): ConsentimentoWhatsapp => ({
  autorizouEm: c.optedInAt,
  recusouEm: c.optedOutAt,
})

export async function consentimentoDoCliente(
  clienteId: string,
): Promise<Resultado<ConsentimentoWhatsapp>> {
  const r = await pedir<ConsentimentoDaApi>(
    `/api/clientes/${encodeURIComponent(clienteId)}/consentimento-whatsapp`,
  )

  return r.ok ? { ok: true, dados: paraConsentimento(r.dados) } : r
}

export async function registrarConsentimento(
  clienteId: string,
  decisao: 'autorizou' | 'recusou',
): Promise<Resultado<ConsentimentoWhatsapp>> {
  const r = await pedir<ConsentimentoDaApi>(
    `/api/clientes/${encodeURIComponent(clienteId)}/consentimento-whatsapp`,
    {
      method: 'PUT',
      body: JSON.stringify({ decision: decisao === 'autorizou' ? 'opt_in' : 'opt_out' }),
    },
  )

  return r.ok ? { ok: true, dados: paraConsentimento(r.dados) } : r
}

/** O historico da ficha — RF-011. */
export async function contatosDoCliente(clienteId: string): Promise<Resultado<ContatoCliente[]>> {
  const r = await pedir<{ contacts: ContatoDaApi[] }>(
    `/api/clientes/${encodeURIComponent(clienteId)}/contatos`,
  )

  return r.ok ? { ok: true, dados: r.dados.contacts.map(paraContato) } : r
}

/**
 * Lanca um contato — RF-011.
 *
 * `data` opcional: ausente, a api usa o dia de hoje pelo relogio DELA. A tela
 * poderia mandar o do navegador, mas o relogio do navegador e do usuario — e
 * um cliente com a data errada gravaria o contato no ano que vem.
 */
export async function lancarContato(
  clienteId: string,
  contato: { tipo: TipoDeContato; descricao: string; data?: string },
): Promise<Resultado<ContatoCliente>> {
  const r = await pedir<ContatoDaApi>(`/api/clientes/${encodeURIComponent(clienteId)}/contatos`, {
    method: 'POST',
    body: JSON.stringify({
      kind: TIPO_PARA_API[contato.tipo],
      description: contato.descricao,
      ...(contato.data === undefined ? {} : { happenedOn: contato.data }),
    }),
  })

  return r.ok ? { ok: true, dados: paraContato(r.dados) } : r
}

/* -------------------------------------------------------------------------- */
/* A ficha — RF-011                                                           */
/* -------------------------------------------------------------------------- */

export type EnderecoDoCliente = {
  cep: string | null
  logradouro: string | null
  numero: string | null
  complemento: string | null
  bairro: string | null
  cidade: string | null
  uf: string | null
}

/**
 * O cliente da ficha.
 *
 * Tudo anulavel menos nome e id, ao contrario do `Cliente` do mock: a RF-009
 * deixa cadastrar so com o nome, e um tipo que exige documento e endereco
 * obrigaria a tela a inventar `''` para quem nao tem — e `''` desenha como se
 * o campo estivesse la e vazio, quando na verdade nunca foi preenchido.
 */
/**
 * O que falta para o cadastro do cliente ficar completo — DEC-025.
 *
 * Copia de `camposFaltandoNoCliente` do contrato: o web so importa TIPOS de
 * `@na-regua/contracts`, porque o bundler nao resolve os imports `.js` do
 * pacote em tempo de execucao. `clientes-api.test.ts` compara as duas contra
 * o contrato de verdade, e acusa no dia em que divergirem.
 */
type CadastroParaConferir = {
  readonly document: string | null
  readonly phone: string | null
  readonly address: {
    readonly zipCode: string | null
    readonly street: string | null
    readonly number: string | null
    readonly district: string | null
    readonly city: string | null
    readonly state: string | null
  }
}

export function camposFaltandoNoCliente(c: CadastroParaConferir): string[] {
  const vazio = (v: string | null) => v === null || v.trim() === ''
  const e = c.address
  /* Sem CPF/CNPJ nao e falta (DEC-025 revisada, 2026-11-18): e pessoa fisica
     que nao informou o CPF. */
  const pessoa = vazio(c.phone) ? ['celular'] : []

  /* Endereco e opcional (DEC-025 revisada): sem nenhum, nada falta. Pela
     metade, falta o resto. */
  if (semEnderecoParaNota(c)) return pessoa

  return [
    ...pessoa,
    ...(
      [
        [e.zipCode, 'CEP'],
        [e.street, 'rua'],
        [e.number, 'número'],
        [e.district, 'bairro'],
        [e.city, 'cidade'],
        [e.state, 'UF'],
      ] as const
    )
      .filter(([valor]) => vazio(valor))
      .map(([, nome]) => nome),
  ]
}

/**
 * Cliente sem endereco nenhum — copia de `semEnderecoParaNota` do contrato.
 * Nao e cadastro incompleto; e o caso do aviso de que o endereco sera preciso
 * para emitir nota fiscal de servico.
 */
export function semEnderecoParaNota(c: Pick<CadastroParaConferir, 'address'>): boolean {
  const e = c.address
  return [e.zipCode, e.street, e.number, e.district, e.city, e.state].every(
    (v) => v === null || v.trim() === '',
  )
}

export type ClienteDaFicha = {
  id: string
  nome: string
  /* Razao social fica em `nome`; este e o apelido pelo qual a loja conhece o
     cliente. Nulo em pessoa fisica, que nao tem fantasia. */
  nomeFantasia: string | null
  documento: string | null
  /** Derivado do documento — 11 digitos e fisica, 14 e juridica. */
  tipoPessoa: 'fisica' | 'juridica' | null
  /** Derivado do telefone: os dois primeiros digitos. */
  ddd: string | null
  celular: string | null
  telefone: string | null
  email: string | null
  observacao: string | null
  limiteFiado: number
  saldoFiado: number
  endereco: EnderecoDoCliente
  /** O que falta para o cadastro ficar completo (DEC-025). Vazio = completo. */
  faltando: string[]
  /**
   * Quando o pedido de exclusao do titular foi atendido — RF-127.
   *
   * Nulo na esmagadora maioria. A ficha precisa disto para nao oferecer
   * "atender pedido de exclusao" a quem ja foi anonimizado: o clique voltaria
   * 409, e o lojista poderia achar que o pedido anterior nao valeu.
   */
  anonimizadoEm: string | null
  /**
   * Quando o lojista tirou este cliente da lista — RF-009.
   *
   * Nulo = ativo. A ficha CONTINUA abrindo depois de excluido, e e por isso
   * que este campo existe: e ela que mostra o aviso e o botao de reativar.
   *
   * Nao confundir com o filtro "inativos" da lista, que quer dizer outra
   * coisa — cliente que nao compra ha sessenta dias.
   */
  excluidoEm: string | null
}

type FichaDaApi = {
  id: string
  name: string
  tradeName: string | null
  document: string | null
  phone: string | null
  email: string | null
  notes: string | null
  walletLimitCents: number
  walletBalanceCents: number
  address: {
    zipCode: string | null
    street: string | null
    number: string | null
    complement: string | null
    district: string | null
    city: string | null
    state: string | null
  }
  anonymizedAt: string | null
  deletedAt: string | null
}

/**
 * Tipo de pessoa e DDD sao DERIVADOS aqui, e nao colunas no banco.
 *
 * Guardar os dois criaria uma segunda fonte de verdade: bastaria alguem trocar
 * o CPF por um CNPJ sem mexer no `tipo_pessoa` para a ficha passar a mentir. A
 * regra e a mesma do backend (`tipoDePessoa` e `dddDe` em contracts), e vale
 * repeti-la aqui porque o front precisa dela para desenhar antes de salvar.
 */
function tipoDePessoa(documento: string | null): 'fisica' | 'juridica' | null {
  if (documento === null) return null
  const d = documento.replace(/\D/g, '')
  if (d.length === 11) return 'fisica'
  if (d.length === 14) return 'juridica'
  return null
}

export async function buscarCliente(id: string): Promise<Resultado<ClienteDaFicha>> {
  const r = await pedir<FichaDaApi>(`/api/clientes/${encodeURIComponent(id)}`)

  if (!r.ok) return r

  const c = r.dados
  const digitos = c.phone?.replace(/\D/g, '') ?? null

  return {
    ok: true,
    dados: {
      id: c.id,
      nome: c.name,
      nomeFantasia: c.tradeName,
      documento: c.document,
      tipoPessoa: tipoDePessoa(c.document),
      /* Menos de dez digitos nao tem DDD: e um telefone antigo ou incompleto,
         e cortar os dois primeiros ali inventaria um codigo de area. */
      ddd: digitos !== null && digitos.length >= 10 ? digitos.slice(0, 2) : null,
      celular: digitos !== null && digitos.length >= 10 ? digitos.slice(2) : digitos,
      telefone: c.phone,
      email: c.email,
      observacao: c.notes,
      limiteFiado: c.walletLimitCents / 100,
      saldoFiado: c.walletBalanceCents / 100,
      endereco: {
        cep: c.address.zipCode,
        logradouro: c.address.street,
        numero: c.address.number,
        complemento: c.address.complement,
        bairro: c.address.district,
        cidade: c.address.city,
        uf: c.address.state,
      },
      faltando: camposFaltandoNoCliente(c),
      anonimizadoEm: c.anonymizedAt,
      excluidoEm: c.deletedAt,
    },
  }
}

/**
 * Tira o cliente da lista — RF-009.
 *
 * Nada e apagado: a linha fica, e o historico de vendas continua apontando
 * para ela. Por isso ha volta, logo abaixo.
 *
 * Recusa com fiado em aberto, e a api e quem diz isso — a mensagem dela chega
 * pronta para a tela ("baixe o saldo antes de excluir").
 */
export async function excluirCliente(
  id: string,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const r = await pedir<unknown>(`/api/clientes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })

  return r.ok ? { ok: true } : { ok: false, erro: r.erro }
}

/** Traz o cliente de volta para a lista — RF-009. */
export async function reativarCliente(
  id: string,
): Promise<{ ok: true } | { ok: false; erro: string }> {
  const r = await pedir<unknown>(`/api/clientes/${encodeURIComponent(id)}/reativacao`, {
    method: 'POST',
  })

  return r.ok ? { ok: true } : { ok: false, erro: r.erro }
}

/**
 * As ultimas compras do cliente — RF-011.
 *
 * Do historico de vendas, filtrado pelo cliente no servidor. Antes era uma
 * lista fixa com ids de exemplo ('cli-1'): para cliente de verdade a ficha
 * mostrava "nunca comprou" mesmo com vendas.
 */
export async function comprasDoCliente(clienteId: string): Promise<Resultado<CompraCliente[]>> {
  const r = await pedir<{
    sales: {
      id: string
      number: number
      soldAt: string
      status: string
      grossAmountCents: number
      discountCents: number
      items: { quantity: number }[]
      payments: { method: string }[]
    }[]
  }>(`/api/vendas/historico?customerId=${encodeURIComponent(clienteId)}&pageSize=20`)
  if (!r.ok) return r
  return {
    ok: true,
    dados: r.dados.sales
      .filter((v) => v.status !== 'cancelled' && v.status !== 'returned')
      .map((v) => ({
        id: v.id,
        numero: String(v.number),
        data: diaDe(v.soldAt),
        valor: (v.grossAmountCents - v.discountCents) / 100,
        itens: v.items.reduce((acc, i) => acc + i.quantity, 0),
        formaPagamento: v.payments.map((p) => ROTULO_DO_METODO[p.method] ?? p.method).join(' + '),
      })),
  }
}

const ROTULO_DO_METODO: Record<string, string> = {
  cash: 'Dinheiro',
  pix: 'Pix',
  debit: 'Débito',
  credit: 'Crédito',
  wallet: 'Carteira',
}

/**
 * O que o cliente ainda deve — RF-072.
 *
 * Contas a receber em aberto, filtradas pelo cliente no servidor. Antes era
 * uma lista fixa com ids de exemplo: a ficha nunca mostrava divida de verdade.
 */
export async function pendenciasDoCliente(
  clienteId: string,
): Promise<Resultado<PendenciaCliente[]>> {
  const r = await pedir<{
    grupos: {
      faixa: string
      receivables: ({
        id: string
        description: string
        dueDate: string
        amountCents: number
        settledAmountCents: number
      } & UltimaCobranca)[]
    }[]
  }>(`/api/contas-a-receber?cliente=${encodeURIComponent(clienteId)}`)
  if (!r.ok) return r
  return {
    ok: true,
    dados: r.dados.grupos.flatMap((g) =>
      g.receivables.map((t) => ({
        id: t.id,
        referente: t.description,
        vencimento: t.dueDate,
        valor: (t.amountCents - t.settledAmountCents) / 100,
        status: g.faixa === 'overdue' ? 'vencido' : t.settledAmountCents > 0 ? 'parcial' : 'aberto',
        ultimaCobranca: descreverUltimaCobranca(t),
      })),
    ),
  }
}

export type { Cliente }

/* -------------------------------------------------------------------------- */
/* Importacao                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Importa clientes de verdade — NR-072, US-008.
 *
 * Ate agora era `await delay(1200)`: a tela dizia "80 importados" e nao gravava
 * nada. Agora manda o lote para `POST /clientes/importacao` e devolve o que o
 * SERVIDOR aceitou.
 *
 * Documento e celular vao so com DIGITOS. Planilha vem com ponto, traco,
 * parenteses e espaco, e o contrato valida o formato limpo — mandar como veio
 * faria toda linha ser recusada por um motivo que nao e culpa de quem digitou.
 *
 * Linha sem nome e recusada aqui, com o numero da linha. O contrato tambem
 * recusaria, mas a recusa dele derruba o LOTE INTEIRO por forma invalida — e
 * uma planilha com uma linha em branco no fim e o caso mais comum que existe.
 */
export async function confirmarImportacaoClientes(
  registros: Record<string, string>[],
): Promise<ResultadoDaImportacao> {
  const recusadas: LinhaRecusada[] = []
  const enviar: Record<string, unknown>[] = []
  const origem: number[] = []

  const digitos = (v: string | undefined) => (v ?? '').replace(/\D/g, '')

  registros.forEach((r, index) => {
    const nome = (r.nome ?? '').trim()

    if (nome.length < 2) {
      recusadas.push({ index, description: nome, reason: 'Nome vazio ou curto demais.' })
      return
    }

    const documento = digitos(r.documento)
    const celular = digitos(r.celular)
    const email = (r.email ?? '').trim()

    origem.push(index)
    enviar.push({
      name: nome,
      ...(documento !== '' ? { document: documento } : {}),
      phone: celular,
      ...(email !== '' ? { email } : {}),
      address: {
        zipCode: digitos(r.cep),
        street: (r.rua ?? '').trim(),
        number: (r.numero ?? '').trim(),
        ...((r.complemento ?? '').trim() !== ''
          ? { complement: (r.complemento ?? '').trim() }
          : {}),
        district: (r.bairro ?? '').trim(),
        city: (r.cidade ?? '').trim(),
        state: (r.uf ?? '').trim().toUpperCase(),
      },
    })
  })

  if (enviar.length === 0) return { importados: 0, recusadas }

  const r = await pedir<{ imported: number; rejected: LinhaRecusada[] }>(
    '/api/clientes/importacao',
    { method: 'POST', body: JSON.stringify({ customers: enviar }) },
  )

  if (!r.ok) {
    return {
      importados: 0,
      recusadas: [
        ...recusadas,
        ...enviar.map((_, i) => ({
          index: origem[i]!,
          description: String(enviar[i]!.name),
          reason: r.erro,
        })),
      ],
    }
  }

  return {
    importados: r.dados.imported,
    recusadas: [
      ...recusadas,
      ...r.dados.rejected.map((rec) => ({ ...rec, index: origem[rec.index] ?? rec.index })),
    ],
  }
}

/* -------------------------------------------------------------------------- */
/* A lista — RF-011, US-036                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Um cliente na lista, com o historico que a tela mostra.
 *
 * O historico vem JUNTO da api, numa consulta so: a tela mostra "ultima compra"
 * em toda linha, e busca-lo por cliente daria vinte e cinco idas ao servidor
 * para uma pagina.
 */
export type ClienteDaLista = {
  id: string
  nome: string
  documento: string | null
  celular: string | null
  email: string | null
  /** Saldo devedor do fiado, em reais. */
  saldoFiado: number
  /** Nulo = NUNCA comprou. Nao e o mesmo que "comprou ha muito tempo". */
  ultimaCompra: string | null
  totalCompras: number
  valorTotal: number
  /** O que falta para o cadastro ficar completo (DEC-025). Vazio = completo. */
  faltando: string[]
}

export type FiltroDeCliente = 'todos' | 'inativos' | 'fiado'

export type ListaDeClientes = {
  clientes: ClienteDaLista[]
  total: number
  pagina: number
  porPagina: number
}

type ClienteDaApi = {
  id: string
  name: string
  tradeName: string | null
  document: string | null
  phone: string | null
  email: string | null
  walletBalanceCents: number
  lastSaleOn: string | null
  salesCount: number
  totalSpentCents: number
  address: {
    zipCode: string | null
    street: string | null
    number: string | null
    district: string | null
    city: string | null
    state: string | null
  }
}

export async function listarClientes(opcoes: {
  termo?: string
  filtro?: FiltroDeCliente
  pagina?: number
}): Promise<Resultado<ListaDeClientes>> {
  const query = new URLSearchParams()
  if (opcoes.termo) query.set('q', opcoes.termo)
  if (opcoes.filtro && opcoes.filtro !== 'todos') query.set('filter', opcoes.filtro)
  if (opcoes.pagina && opcoes.pagina > 1) query.set('page', String(opcoes.pagina))

  const r = await pedir<{
    customers: ClienteDaApi[]
    total: number
    page: number
    pageSize: number
  }>(`/api/clientes?${query.toString()}`)

  if (!r.ok) return r

  return {
    ok: true,
    dados: {
      clientes: r.dados.customers.map((c) => ({
        id: c.id,
        /* PJ aparece pelo fantasia: e por ele que o balcao procura. */
        nome: c.tradeName ?? c.name,
        documento: c.document,
        celular: c.phone,
        email: c.email,
        saldoFiado: c.walletBalanceCents / 100,
        ultimaCompra: c.lastSaleOn,
        totalCompras: c.salesCount,
        valorTotal: c.totalSpentCents / 100,
        faltando: camposFaltandoNoCliente(c),
      })),
      total: r.dados.total,
      pagina: r.dados.page,
      porPagina: r.dados.pageSize,
    },
  }
}

/* -------------------------------------------------------------------------- */
/* Direitos do titular — NR-086, RF-127, RF-128                               */
/* -------------------------------------------------------------------------- */

/**
 * O comprovante da anonimizacao.
 *
 * Nao e um `ok`. O titular pediu EXCLUSAO e recebeu ANONIMIZACAO, e a diferenca
 * precisa estar escrita: o comprovante lista o que foi substituido, o que ficou
 * e por que — e e com ele que o lojista responde ao titular, e se preciso a
 * ANPD.
 */
export type ComprovanteDeAnonimizacao = {
  customerId: string
  anonymizedAt: string
  anonymizedBy: string
  scrubbedFields: string[]
  preserved: { what: string; rows: number; because: string }[]
  deleted: { what: string; rows: number }[]
}

/** Anonimiza — irreversivel. O motivo e obrigatorio no servidor. */
export const anonimizarCliente = (
  clienteId: string,
  motivo: string,
): Promise<Resultado<ComprovanteDeAnonimizacao>> =>
  pedir<ComprovanteDeAnonimizacao>(`/api/clientes/${encodeURIComponent(clienteId)}/anonimizacao`, {
    method: 'POST',
    body: JSON.stringify({ reason: motivo }),
  })

/* -------------------------------------------------------------------------- */
/* Inadimplentes — RF-071                                                     */
/* -------------------------------------------------------------------------- */

export type ClienteInadimplente = {
  id: string
  nome: string
  celular: string | null
  /** Vencido e nao pago, em reais. Parcela de cartao nao entra. */
  vencido: number
  venceuEm: string
  diasDeAtraso: number
  titulos: number
}

/** Do maior valor vencido para o menor — e por onde a cobranca comeca. */
export async function listarInadimplentes(): Promise<Resultado<ClienteInadimplente[]>> {
  const r = await pedir<{
    customers: {
      customerId: string
      name: string
      phone: string | null
      overdueCents: number
      oldestDueOn: string
      daysOverdue: number
      receivablesCount: number
    }[]
  }>('/api/clientes/inadimplentes')
  if (!r.ok) return r
  return {
    ok: true,
    dados: r.dados.customers.map((c) => ({
      id: c.customerId,
      nome: c.name,
      celular: c.phone,
      vencido: c.overdueCents / 100,
      venceuEm: c.oldestDueOn,
      diasDeAtraso: c.daysOverdue,
      titulos: c.receivablesCount,
    })),
  }
}

/**
 * Os numeros do topo da tela — NR-211. Sobre a loja inteira: nao mudam com a
 * busca nem com o filtro, e "Sem comprar ha 60 dias" aparece ao abrir a tela,
 * sem precisar clicar no filtro. Valores em REAIS, como o resto desta lib.
 */
export type ResumoDeClientes = {
  total: number
  comPendencia: number
  totalPendente: number
  semComprar: number
}

export async function resumoDeClientes(): Promise<Resultado<ResumoDeClientes>> {
  const r = await pedir<{
    total: number
    withBalance: { count: number; balanceCents: number }
    inactive: number
  }>('/api/clientes/resumo')
  if (!r.ok) return r
  return {
    ok: true,
    dados: {
      total: r.dados.total,
      comPendencia: r.dados.withBalance.count,
      totalPendente: r.dados.withBalance.balanceCents / 100,
      semComprar: r.dados.inactive,
    },
  }
}
