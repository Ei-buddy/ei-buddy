import type { AmbienteFiscal } from '@na-regua/contracts'
import { chamarApi } from './api'

/**
 * Dados da empresa no app — RF-003.
 *
 * As mesmas rotas do web: `GET`/`PUT /empresa` e `GET /enderecos/cep/:cep`.
 * A tela abria com a mercearia de exemplo de `mock-data`, e "salvar" era um
 * `delay` — quem salvasse achava que tinha gravado.
 *
 * CNPJ e certificado ficam de fora: trocar CNPJ e outra empresa (o contrato
 * nem aceita), e o .pfx com senha nao e coisa para teclado de toque.
 */

type Resultado<T> = { ok: true; dados: T } | { ok: false; erro: string }

/* -------------------------------------------------------------------------- */
/* CEP                                                                        */
/* -------------------------------------------------------------------------- */

export type EnderecoCep = {
  logradouro: string
  bairro: string
  cidade: string
  uf: string
}

/** Busca o endereco pelo CEP — BrasilAPI, pelo nosso backend. */
export async function buscarCep(cep: string): Promise<Resultado<EnderecoCep>> {
  const digitos = cep.replace(/\D/g, '')
  if (digitos.length !== 8) return { ok: false, erro: 'CEP incompleto.' }

  const r = await chamarApi<{
    street: string | null
    district: string | null
    city: string | null
    state: string | null
  }>(`/enderecos/cep/${digitos}`)
  if (!r.ok) return { ok: false, erro: r.message }

  /* Campo ausente vira vazio: CEP de cidade inteira nao tem logradouro. */
  return {
    ok: true,
    dados: {
      logradouro: r.dados.street ?? '',
      bairro: r.dados.district ?? '',
      cidade: r.dados.city ?? '',
      uf: r.dados.state ?? '',
    },
  }
}

/* -------------------------------------------------------------------------- */
/* CNPJ                                                                       */
/* -------------------------------------------------------------------------- */

export type DadosDoCnpj = {
  razaoSocial: string
  nomeFantasia: string
  cep: string
  logradouro: string
  numero: string
  bairro: string
  cidade: string
  uf: string
}

/** Preenche cadastro pelo CNPJ — Receita via BrasilAPI, pelo nosso backend. */
export async function buscarCnpj(cnpj: string): Promise<Resultado<DadosDoCnpj>> {
  const digitos = cnpj.replace(/\D/g, '')
  if (digitos.length !== 14) return { ok: false, erro: 'Informe o CNPJ completo antes de buscar.' }

  const r = await chamarApi<{
    legalName: string
    tradeName: string | null
    zipCode: string | null
    street: string | null
    streetNumber: string | null
    district: string | null
    city: string | null
    state: string | null
  }>(`/empresas/cnpj/${digitos}`)
  if (!r.ok) return { ok: false, erro: r.message }

  return {
    ok: true,
    dados: {
      razaoSocial: r.dados.legalName,
      nomeFantasia: r.dados.tradeName ?? '',
      cep: r.dados.zipCode ?? '',
      logradouro: r.dados.street ?? '',
      numero: r.dados.streetNumber ?? '',
      bairro: r.dados.district ?? '',
      cidade: r.dados.city ?? '',
      uf: r.dados.state ?? '',
    },
  }
}

/* -------------------------------------------------------------------------- */
/* Cadastro da loja                                                           */
/* -------------------------------------------------------------------------- */

export type DadosEmpresa = {
  cnpj: string
  razaoSocial: string
  nomeFantasia: string
  inscricaoEstadual: string
  inscricaoMunicipal: string
  ramoAtividade: string
  /** Codigo de Tributacao Nacional da NFS-e, 6 digitos — DEC-031. */
  codigoTributacaoNacional: string
  /** Aliquota do ISS como digitada ("2,79") — DEC-031. */
  aliquotaIss: string
  cep: string
  logradouro: string
  numero: string
  complemento: string
  bairro: string
  cidade: string
  uf: string
  ddd: string
  celular: string
}

type EmpresaDaApi = {
  cnpj: string
  legalName: string
  tradeName: string
  phone: string
  stateRegistration: string | null
  municipalRegistration: string | null
  businessSegment: string | null
  nationalServiceCode: string | null
  issRatePercent: number | null
  address: {
    zipCode: string | null
    street: string | null
    number: string | null
    complement: string | null
    district: string | null
    city: string | null
    state: string | null
  }
}

/** Nulo da api vira `''`, que e o que um campo aceita. */
function paraTela(e: EmpresaDaApi): DadosEmpresa {
  const digitos = e.phone.replace(/\D/g, '')
  return {
    cnpj: e.cnpj,
    razaoSocial: e.legalName,
    nomeFantasia: e.tradeName,
    inscricaoEstadual: e.stateRegistration ?? '',
    inscricaoMunicipal: e.municipalRegistration ?? '',
    ramoAtividade: ramoDaLista(e.businessSegment ?? ''),
    codigoTributacaoNacional: e.nationalServiceCode ?? '',
    aliquotaIss: e.issRatePercent === null ? '' : String(e.issRatePercent).replace('.', ','),
    cep: e.address.zipCode ?? '',
    logradouro: e.address.street ?? '',
    numero: e.address.number ?? '',
    complemento: e.address.complement ?? '',
    bairro: e.address.district ?? '',
    cidade: e.address.city ?? '',
    uf: e.address.state ?? '',
    /* Menos de dez digitos nao tem DDD: cortar inventaria um codigo de area. */
    ddd: digitos.length >= 10 ? digitos.slice(0, 2) : '',
    celular: digitos.length >= 10 ? digitos.slice(2) : digitos,
  }
}

export async function carregarEmpresa(): Promise<Resultado<DadosEmpresa>> {
  const r = await chamarApi<EmpresaDaApi>('/empresa')
  return r.ok ? { ok: true, dados: paraTela(r.dados) } : { ok: false, erro: r.message }
}

/**
 * Grava o cadastro — RF-003.
 *
 * Campo vazio NAO viaja: o contrato tem minimos de tamanho, e mandar
 * `stateRegistration: ''` recusaria o MEI que nao tem inscricao. Ausente e
 * "nao mexa". O CNPJ tambem nao vai — o contrato o omite, e o `.strict()`
 * recusaria o pedido inteiro.
 *
 * Devolve o que o SERVIDOR gravou, para a tela nao discordar do banco.
 */
/** A aliquota como a api quer ("2,79" -> 2.79). Vazio nao viaja. */
export function aliquotaParaApi(texto: string): { issRatePercent?: number | string } {
  const limpo = texto.trim().replace('%', '').trim()
  if (limpo === '') return {}
  const numero = Number(limpo.replace(/\./g, '').replace(',', '.'))
  return { issRatePercent: Number.isNaN(numero) ? limpo : numero }
}

export async function salvarEmpresa(dados: DadosEmpresa): Promise<Resultado<DadosEmpresa>> {
  const seTiver = (chave: string, valor: string) =>
    valor.trim() === '' ? {} : { [chave]: valor.trim() }

  const endereco = {
    ...seTiver('zipCode', dados.cep.replace(/\D/g, '')),
    ...seTiver('street', dados.logradouro),
    ...seTiver('number', dados.numero),
    ...seTiver('complement', dados.complemento),
    ...seTiver('district', dados.bairro),
    ...seTiver('city', dados.cidade),
    ...seTiver('state', dados.uf.toUpperCase()),
  }
  const telefone = `${dados.ddd}${dados.celular}`.replace(/\D/g, '')

  const r = await chamarApi<EmpresaDaApi>('/empresa', {
    method: 'PUT',
    body: {
      ...seTiver('legalName', dados.razaoSocial),
      ...seTiver('tradeName', dados.nomeFantasia),
      ...(telefone === '' ? {} : { phone: telefone }),
      ...seTiver('stateRegistration', dados.inscricaoEstadual),
      ...seTiver('municipalRegistration', dados.inscricaoMunicipal),
      ...seTiver('nationalServiceCode', dados.codigoTributacaoNacional.replace(/\D/g, '')),
      ...aliquotaParaApi(dados.aliquotaIss),
      ...seTiver('businessSegment', dados.ramoAtividade),
      ...(Object.keys(endereco).length === 0 ? {} : { address: endereco }),
    },
  })
  return r.ok ? { ok: true, dados: paraTela(r.dados) } : { ok: false, erro: r.message }
}

export const RAMOS_ATIVIDADE = [
  'Comércio varejista de alimentos',
  'Mercearia e minimercado',
  'Restaurante e lanchonete',
  'Padaria e confeitaria',
  'Moda e vestuário',
  'Calçados e acessórios',
  'Farmácia e saúde',
  'Salão de beleza e estética',
  'Casa, construção e ferragens',
  'Papelaria e informática',
  'Pet shop',
  'Oficina e autopeças',
  'Serviços em geral',
  'Outro',
]

const semAcento = (texto: string) =>
  texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

/**
 * O ramo gravado, escrito como na lista.
 *
 * A web ja gravou esta lista sem acento, e o app com acento: a mesma empresa
 * aparecia com ramo num e com "Selecione" no outro.
 */
export function ramoDaLista(gravado: string): string {
  return RAMOS_ATIVIDADE.find((r) => semAcento(r) === semAcento(gravado.trim())) ?? gravado
}

export const UFS = [
  'AC',
  'AL',
  'AM',
  'AP',
  'BA',
  'CE',
  'DF',
  'ES',
  'GO',
  'MA',
  'MG',
  'MS',
  'MT',
  'PA',
  'PB',
  'PE',
  'PI',
  'PR',
  'RJ',
  'RN',
  'RO',
  'RR',
  'RS',
  'SC',
  'SE',
  'SP',
  'TO',
]

/* -------------------------------------------------------------------------- */
/* Certificado digital — RF-004                                               */
/* -------------------------------------------------------------------------- */

export type SituacaoFiscal = {
  /** Onde o servidor emite hoje — NR-264. `null` se ele ainda nao diz. */
  ambiente: AmbienteFiscal | null
  temCertificado: boolean
  validoAte: string | null
  temCscProducao: boolean
  temCscHomologacao: boolean
  /** Cadastro da empresa na Focus NFe, feito pela EiBuddy como revenda — NR-183. */
  focus: { disponivel: boolean; cadastradaEm: string | null; erro: string | null }
}

type SituacaoDaApi = {
  environment?: AmbienteFiscal
  hasCertificate: boolean
  certificateExpiresAt: string | null
  hasCscProduction?: boolean
  hasCscHomologation?: boolean
  focus?: { available: boolean; syncedAt: string | null; error: string | null }
}

const paraSituacao = (d: SituacaoDaApi): SituacaoFiscal => ({
  ambiente: d.environment ?? null,
  temCertificado: d.hasCertificate,
  validoAte: d.certificateExpiresAt,
  temCscProducao: d.hasCscProduction ?? false,
  temCscHomologacao: d.hasCscHomologation ?? false,
  focus: {
    disponivel: d.focus?.available ?? false,
    cadastradaEm: d.focus?.syncedAt ?? null,
    erro: d.focus?.error ?? null,
  },
})

export async function carregarSituacaoFiscal(): Promise<Resultado<SituacaoFiscal>> {
  const r = await chamarApi<SituacaoDaApi>('/empresa/credenciais-fiscais')
  if (!r.ok) return { ok: false, erro: r.message }
  return { ok: true, dados: paraSituacao(r.dados) }
}

/**
 * Guarda o CSC da NFC-e e, no servidor, recadastra a empresa na Focus — o mesmo
 * `PUT` do web (NR-183). So vai o ambiente preenchido.
 */
export async function salvarCsc(csc: {
  producao?: { id: string; code: string }
  homologacao?: { id: string; code: string }
}): Promise<Resultado<SituacaoFiscal>> {
  const r = await chamarApi<SituacaoDaApi>('/empresa/credenciais-fiscais', {
    method: 'PUT',
    body: {
      ...(csc.producao === undefined ? {} : { cscProduction: csc.producao }),
      ...(csc.homologacao === undefined ? {} : { cscHomologation: csc.homologacao }),
    },
  })
  if (!r.ok) return { ok: false, erro: r.message }
  return { ok: true, dados: paraSituacao(r.dados) }
}

/**
 * Envia o certificado A1 — o mesmo `PUT` do web.
 *
 * O arquivo vai em base64 dentro do JSON; o servidor guarda cifrado e nunca
 * devolve nem o arquivo nem a senha.
 */
export async function enviarCertificado(
  base64: string,
  senha: string,
  /** Opcional desde a NR-214: o servidor le a validade do proprio arquivo. */
  validoAte: string | null = null,
): Promise<Resultado<SituacaoFiscal>> {
  const r = await chamarApi<SituacaoDaApi>('/empresa/credenciais-fiscais', {
    method: 'PUT',
    body: {
      certificateBase64: base64,
      certificatePassword: senha,
      ...(validoAte === null ? {} : { certificateExpiresAt: validoAte }),
    },
  })
  if (!r.ok) return { ok: false, erro: r.message }
  return { ok: true, dados: paraSituacao(r.dados) }
}

/* -------------------------------------------------------------------------- */
/* Celular do canal — RF-132                                                  */
/* -------------------------------------------------------------------------- */

export async function celularDoCanal(): Promise<string | null> {
  const r = await chamarApi<{ phone: string | null }>('/auth/telefone')
  return r.ok ? r.dados.phone : null
}

/**
 * Troca o celular que opera a loja pelo WhatsApp. Pede a senha atual: quem
 * pega o celular destravado de alguem nao deve conseguir sequestrar o canal.
 */
export async function trocarCelularDoCanal(
  celular: string,
  senha: string,
): Promise<Resultado<string>> {
  const r = await chamarApi<{ phone: string }>('/auth/telefone', {
    method: 'PUT',
    body: { phone: celular.replace(/\D/g, ''), secret: senha },
  })
  return r.ok ? { ok: true, dados: r.dados.phone } : { ok: false, erro: r.message }
}

/* -------------------------------------------------------------------------- */
/* Exportacao dos dados — LGPD art. 18                                        */
/* -------------------------------------------------------------------------- */

export type ResultadoDaExportacao = {
  manifest: { collections: { name: string; rows: number }[] }
  location: string
}

export async function exportarDados(): Promise<Resultado<ResultadoDaExportacao>> {
  const r = await chamarApi<ResultadoDaExportacao>('/privacidade/exportacoes', {
    method: 'POST',
    body: {},
  })
  return r.ok ? { ok: true, dados: r.dados } : { ok: false, erro: r.message }
}
