import { z } from 'zod'
import {
  dateTimeSchema,
  idSchema,
  moneyCentsSchema,
  unitOfMeasureSchema,
} from '../common/primitives.js'
import { ambienteFiscalSchema } from '../fiscal/ambiente.js'
import { paymentMethodSchema } from '../sale/sale.js'

/**
 * Nota fiscal — glossario `Invoice`. RF-045 a RF-054.
 *
 * Estes schemas sao o contrato entre `core` e o adapter `fiscal`. Ficam aqui, e
 * nao em `core`, por um motivo estrutural: a regra `adapter-nao-importa-core`
 * proibe `fiscal` de conhecer `core`, entao os dois lados precisam de um
 * vocabulario comum que nenhum dos dois possua. E o que `contracts` e.
 *
 * Valida forma, nunca regra: "o NCM tem 8 digitos" e aqui; "esta nota ainda
 * esta no prazo legal de cancelamento" e `core`.
 */

/**
 * NCM — 8 digitos, a classificacao da mercadoria.
 *
 * Valida so o formato. Se o 8 digitos existe na tabela vigente e pergunta para
 * a SEFAZ, nao para um regex: a tabela muda por ato normativo e uma copia dela
 * aqui envelheceria em silencio.
 */
export const ncmSchema = z
  .string()
  .transform((v) => v.replace(/\D/g, ''))
  .refine((d) => d.length === 8, { message: 'NCM inválido. Deve ter 8 dígitos.' })

/**
 * Codigo de Tributacao Nacional da NFS-e — 6 digitos (DEC-031).
 *
 * E o item da lista de servicos no padrao nacional (o `cTribNac` da DPS).
 * Fica no cadastro da LOJA: e o servico que ela presta. Aceita com pontos
 * ("01.07.01"), como aparece na tabela, e guarda so os digitos.
 */
export const nationalServiceCodeSchema = z
  .string()
  .transform((v) => v.replace(/\D/g, ''))
  .refine((d) => d.length === 6, {
    message: 'Código de Tributação Nacional inválido. Deve ter 6 dígitos.',
  })

/**
 * NBS — Nomenclatura Brasileira de Servicos, 9 digitos (DEC-031).
 *
 * Fica no cadastro do PRODUTO (o servico vendido). Aceita com pontos
 * ("1.0101.10.00"), como aparece na tabela, e guarda so os digitos.
 */
export const nbsCodeSchema = z
  .string()
  .transform((v) => v.replace(/\D/g, ''))
  .refine((d) => d.length === 9, { message: 'NBS inválido. Deve ter 9 dígitos.' })

/**
 * Aliquota do ISS, em pontos percentuais: 2.5 = 2,5% (DEC-031).
 *
 * De 0 a 5: o teto do ISS e 5% (LC 116). O piso legal e 2%, mas empresa do
 * Simples Nacional informa a aliquota efetiva da faixa dela, que pode ficar
 * abaixo — recusar abaixo de 2% barraria justamente o lojista do Simples.
 */
export const issRatePercentSchema = z
  .number({ error: 'Informe a alíquota do ISS em número.' })
  .min(0, 'Alíquota do ISS não pode ser negativa.')
  .max(5, 'Alíquota do ISS vai até 5%.')
  .refine((v) => Math.abs(Math.round(v * 100) - v * 100) < 1e-6, {
    message: 'Alíquota do ISS com no máximo duas casas decimais.',
  })

/**
 * CFOP — 4 digitos, a natureza da operacao.
 *
 * O primeiro digito e o tipo (1/2/3 entrada, 5/6/7 saida) e o segundo, o
 * grupo (1 a 9). "9999" ou "4102" nao existem em tabela nenhuma — a nota
 * voltaria rejeitada (achado do QA). A lista completa muda por ajuste SINIEF;
 * a estrutura, nao.
 */
export const cfopSchema = z
  .string()
  .transform((v) => v.replace(/\D/g, ''))
  .refine((d) => d.length === 4, { message: 'CFOP inválido. Deve ter 4 dígitos.' })
  .refine((d) => /^[123567][1-9]\d{2}$/.test(d), {
    message: 'CFOP inválido. Use um CFOP de saída como 5102 (venda dentro do estado).',
  })

/**
 * CST ou CSOSN — 2 ou 3 digitos.
 *
 * Sao dois codigos diferentes no mesmo campo: quem esta no Simples Nacional
 * usa CSOSN (3 digitos, `101`, `102`, `500`), quem esta no regime normal usa
 * CST (2 digitos, `00`, `40`, `60`). Qual dos dois vale depende do regime da
 * empresa — e isso e regra, entao mora em `core`, nao aqui.
 */
export const taxSituationCodeSchema = z
  .string()
  .transform((v) => v.replace(/\D/g, ''))
  .refine((d) => d.length >= 2 && d.length <= 4, {
    message: 'CST/CSOSN inválido. Deve ter 2 dígitos (CST), 3 (CSOSN) ou 4 (origem + CSOSN).',
  })

/**
 * CSOSN — 3 digitos. O unico aceito no CADASTRO de produto.
 *
 * O produto so atende empresa do Simples Nacional e MEI, e as duas usam CSOSN.
 * Aceitar CST de dois digitos no cadastro era deixar entrar um codigo que a
 * SEFAZ recusaria na primeira nota. A nota em si segue aceitando os dois
 * (`taxSituationCodeSchema`): produto antigo com CST gravado precisa ao menos
 * chegar a emissao, que diz qual item corrigir.
 */
export const csosnSchema = z
  .string()
  .transform((v) => v.replace(/\D/g, ''))
  /*
   * 3 ou 4 digitos — achado do QA: "CSOSN tem que ter 4 digitos". Os sistemas
   * de gestao gravam a ORIGEM da mercadoria junto (0102 = nacional + 102), e e
   * assim que o contador passa. Com 3, a origem e 0 (nacional), como era.
   */
  .refine((d) => d.length === 3 || d.length === 4, {
    message: 'CSOSN inválido. Use 4 dígitos (origem + CSOSN, ex.: 0102) ou 3 (ex.: 102).',
  })
  .refine((d) => d.length === 3 || ORIGENS_VALIDAS.includes(d[0]!), {
    message: 'Origem inválida. O primeiro dígito vai de 0 (nacional) a 8.',
  })
  .refine((d) => CSOSN_VALIDOS.includes(d.slice(-3)), {
    message: 'CSOSN inexistente. Os válidos são 101, 102, 103, 201, 202, 203, 300, 400, 500 e 900.',
  })

/** A origem da mercadoria (tabela A do ICMS): 0 nacional ... 8 nacional com importacao > 70%. */
const ORIGENS_VALIDAS: readonly string[] = ['0', '1', '2', '3', '4', '5', '6', '7', '8']

/**
 * Origem e codigo de um CST/CSOSN gravado — o emissor manda os dois em campos
 * separados. 4 digitos trazem a origem na frente; 2 e 3, origem 0 (nacional).
 */
export function separarOrigem(codigo: string): { origem: number; codigo: string } {
  const d = codigo.replace(/\D/g, '')
  return d.length === 4 ? { origem: Number(d[0]), codigo: d.slice(1) } : { origem: 0, codigo: d }
}

/** A tabela do CSOSN — dez codigos, fixos desde o Ajuste SINIEF 03/2010. */
const CSOSN_VALIDOS: readonly string[] = [
  '101',
  '102',
  '103',
  '201',
  '202',
  '203',
  '300',
  '400',
  '500',
  '900',
]

/**
 * Chave de acesso — os 44 digitos que identificam a nota — RF-045.
 *
 * E o que o lojista informa ao contador e o que o cliente usa para consultar a
 * nota no portal da SEFAZ. Sem ela a nota existe para a SEFAZ e nao existe
 * para ninguem mais, e por isso ela e obrigatoria no resultado autorizado.
 */
export const accessKeySchema = z
  .string()
  .regex(/^\d{44}$/, 'Chave de acesso inválida. Deve ter 44 dígitos.')

/**
 * Estado fiscal da venda, explicito — RF-054. `processing` e a nota pedida que
 * ainda nao tem resposta: ela existe no banco antes de ir para a fila (TRI-038).
 */
export const invoiceStatusSchema = z.enum(
  ['processing', 'authorized', 'contingency', 'rejected', 'cancelled'],
  { error: 'Estado fiscal inválido.' },
)
export type InvoiceStatus = z.infer<typeof invoiceStatusSchema>

/** Item da nota, com a classificacao fiscal que a SEFAZ exige — RF-046. */
export const invoiceItemSchema = z
  .object({
    productId: idSchema,
    description: z.string().trim().min(1, 'Descrição obrigatória.').max(120, 'Descrição longa.'),
    quantity: z.number().int('Quantidade precisa ser inteira.').positive('Quantidade mínima é 1.'),
    unitPriceCents: moneyCentsSchema,
    unitOfMeasure: unitOfMeasureSchema,
    ncm: ncmSchema,
    cfop: cfopSchema,
    taxSituationCode: taxSituationCodeSchema,
    /**
     * A parte do desconto da venda que cabe a este item, ja rateada — NR-243.
     * Sem ela, a nota saia pelo preco cheio enquanto os pagamentos somavam o
     * valor com desconto, e o total pago ficava menor que o da nota.
     */
    discountCents: moneyCentsSchema.optional(),
  })
  .strict()
  .refine((i) => (i.discountCents ?? 0) <= i.unitPriceCents * i.quantity, {
    message: 'Desconto do item maior que o valor dele.',
    path: ['discountCents'],
  })

export type InvoiceItem = z.infer<typeof invoiceItemSchema>

/**
 * Destinatario. Opcional inteiro: NFC-e de balcao sai sem identificacao, que e
 * a maioria das vendas ("CPF na nota?" costuma ser nao).
 */
export const invoiceRecipientSchema = z
  .object({
    name: z.string().trim().min(2, 'Nome muito curto.').max(120, 'Nome muito longo.').optional(),
    /** CPF ou CNPJ, so digitos. Validacao de digito verificador esta em `common/document`. */
    document: z
      .string()
      .transform((v) => v.replace(/\D/g, ''))
      .refine((d) => d.length === 11 || d.length === 14, {
        message: 'Documento inválido. Informe CPF ou CNPJ.',
      })
      .optional(),
  })
  .strict()

export type InvoiceRecipient = z.infer<typeof invoiceRecipientSchema>

/** O que `core` entrega ao adapter para emitir — RF-045. */
export const issueInvoiceRequestSchema = z
  .object({
    companyId: idSchema,
    /**
     * A venda que originou a nota. E tambem a chave de idempotencia da
     * emissao: a mesma venda nunca gera duas notas, por mais vezes que o job
     * seja reprocessado. Nota duplicada e problema fiscal, nao inconveniencia
     * — RNF-043.
     */
    saleId: idSchema,
    series: z.number().int().min(1, 'Série inválida.').max(999, 'Série inválida.'),
    items: z
      .array(invoiceItemSchema)
      .min(1, 'A nota precisa de ao menos um item.')
      .max(200, 'Nota com itens demais. Divida em duas.'),
    payments: z
      .array(z.object({ method: paymentMethodSchema, amountCents: moneyCentsSchema }).strict())
      .min(1, 'Informe ao menos uma forma de pagamento.'),
    recipient: invoiceRecipientSchema.optional(),
    requestedAt: dateTimeSchema,
    /**
     * Quando ESTE envio sai. O pedido pode esperar horas pelo provedor, e a nota
     * leva a data da emissao: e dela que contam os 30 minutos do cancelamento.
     * Ausente vale `requestedAt`.
     */
    sentAt: dateTimeSchema.optional(),
    /**
     * Em que ambiente o pedido foi feito — NR-264. Quem enfileira preenche, e o
     * worker descarta o que veio do outro: um pedido de teste que sobrou na
     * fila nao pode sair como nota de verdade depois da virada. Ausente vale
     * como `homologacao`, que era o unico ambiente antes deste campo.
     */
    environment: ambienteFiscalSchema.optional(),
    /**
     * Quem pediu. Nao vai na nota: serve para o worker nao contar como uso da loja
     * o que o Super Admin pediu dentro dela — NR-413.
     */
    requestedBy: idSchema.optional(),
  })
  .strict()

export type IssueInvoiceRequest = z.infer<typeof issueInvoiceRequestSchema>

/**
 * Rejeicao da SEFAZ — RF-047.
 *
 * Dois campos porque servem a duas pessoas: `code` e o codigo cru, que o
 * contador e o suporte precisam para procurar na documentacao; `message` e o
 * que aparece na tela, em portugues, dizendo o que fazer. Mostrar "Rejeicao
 * 539" ao lojista nao ajuda ninguem.
 */
export const invoiceRejectionSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
  })
  .strict()

export type InvoiceRejection = z.infer<typeof invoiceRejectionSchema>

/**
 * Rejeicoes que o proprio adapter produz, sem transmitir nada.
 *
 * Ficam no contrato, e nao dentro de `fiscal`, porque `core` precisa
 * distinguir uma delas de uma rejeicao vinda da SEFAZ: a primeira e erro de
 * dado nosso, a segunda e resposta do fisco. Sem um vocabulario combinado,
 * `core` compararia string solta com o codigo de um adapter especifico — e a
 * troca de provedor quebraria a regra em silencio.
 */
export const LOCAL_REJECTION_CODES = {
  /** Faltou ou veio errado um dado fiscal obrigatorio — RF-046. */
  validation: 'LOCAL-VALIDACAO',
  /** Chave desconhecida, ou de outra empresa. Nunca "proibido" — RF-122. */
  notFound: 'LOCAL-NOTA-NAO-ENCONTRADA',
  /** O pedido nao chegou ao provedor, e ja passou da hora — NR-265. */
  notSent: 'LOCAL-NAO-ENVIADA',
  /** O provedor diz que ela saiu e foi cancelada por fora do sistema. */
  cancelledAtProvider: 'LOCAL-CANCELADA-NO-EMISSOR',
} as const

/** Dita pelo emissor ao enviar, e por quem pergunta depois: a mesma recusa nos dois. */
export const CANCELLED_AT_PROVIDER: InvoiceRejection = {
  code: LOCAL_REJECTION_CODES.cancelledAtProvider,
  message:
    'Esta NFC-e foi cancelada direto no emissor de notas, fora do sistema. ' +
    'Uma venda não emite uma segunda NFC-e.',
}

export type LocalRejectionCode = (typeof LOCAL_REJECTION_CODES)[keyof typeof LOCAL_REJECTION_CODES]

/**
 * Denegacao: a SEFAZ recusou por irregularidade cadastral do emitente ou do
 * destinatario, e CONSUMIU o numero. Ao contrario da rejeicao comum, reenviar
 * nao resolve — por isso ela nao pode ser pedida de novo (NR-265).
 */
const CODIGOS_DE_DENEGACAO: ReadonlySet<string> = new Set([
  '110',
  '205',
  '301',
  '302',
  '303',
  'SEFAZ-DENEGADA',
])

export const foiDenegada = (r: InvoiceRejection): boolean => CODIGOS_DE_DENEGACAO.has(r.code)

/**
 * Resultado da emissao.
 *
 * Uniao discriminada, e nao objeto com campos nulos, de proposito: rejeicao e
 * contingencia sao RESULTADOS, nao excecoes. Se fossem excecoes, o `catch` mais
 * proximo poderia desfazer a transacao da venda — e RF-047 e RF-052 dizem
 * exatamente o contrario, que a venda permanece registrada. O tipo obriga quem
 * chama a decidir o que fazer nos tres casos.
 *
 * Excecao no adapter fica reservada ao que e falha de infraestrutura de
 * verdade: token invalido, certificado vencido, resposta ilegivel.
 */
export const invoiceIssueResultSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('authorized'),
      accessKey: accessKeySchema,
      number: z.number().int().positive(),
      series: z.number().int().positive(),
      /** Link do DANFE, para enviar ao cliente — RF-048, RF-049. */
      danfeUrl: z.string().url('Link do DANFE inválido.'),
      /** XML autorizado. Guardar por >= 5 anos e de quem persiste — RNF-037. */
      xml: z.string().min(1),
      issuedAt: dateTimeSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('contingency'),
      accessKey: accessKeySchema,
      number: z.number().int().positive(),
      series: z.number().int().positive(),
      xml: z.string().min(1),
      issuedAt: dateTimeSchema,
      /** Por que caiu em contingencia, para a tela explicar — RF-054. */
      reason: z.string().min(1),
    })
    .strict(),
  z
    .object({
      status: z.literal('rejected'),
      rejection: invoiceRejectionSchema,
    })
    .strict(),
])

export type InvoiceIssueResult = z.infer<typeof invoiceIssueResultSchema>

/**
 * O que o provedor sabe da nota de uma venda. `undefined`, e so ele, quer dizer
 * "nunca recebi": e o que autoriza enviar, e o que prova que nada saiu. Nota
 * andando ou cancelada por la nao pode se confundir com isso — TRI-038.
 */
export type InvoiceConsultation =
  InvoiceIssueResult | { readonly status: 'processing' } | CancelledAtProvider

/** O que o provedor guarda do cancelamento. Falta o que ele ainda nao tem para mostrar. */
export type CancelledAtProvider = {
  readonly status: 'cancelled'
  /** A prova perante a SEFAZ. */
  readonly protocol?: string | undefined
  readonly xml?: string | undefined
}

/**
 * Cancelamento — RF-050.
 *
 * `reason` tem minimo de 15 caracteres porque a SEFAZ exige justificativa de 15
 * a 255 caracteres. Recusar aqui, na entrada, e melhor que descobrir na
 * rejeicao: a mensagem fica em portugues e o lojista corrige antes de gastar
 * uma transmissao.
 *
 * O PRAZO legal de cancelamento nao e verificado aqui — e regra, e mora em
 * `core` (RF-051).
 */
export const cancelInvoiceRequestSchema = z
  .object({
    companyId: idSchema,
    accessKey: accessKeySchema,
    reason: z
      .string()
      .trim()
      .min(15, 'A justificativa precisa de ao menos 15 caracteres.')
      .max(255, 'A justificativa passa de 255 caracteres.'),
    requestedAt: dateTimeSchema,
  })
  .strict()

export type CancelInvoiceRequest = z.infer<typeof cancelInvoiceRequestSchema>

/**
 * O que a TELA manda para cancelar a nota da venda — RF-050. Chave e empresa
 * saem do servidor; daqui vem so a justificativa, com o minimo da SEFAZ.
 */
export const cancelSaleInvoiceInputSchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(15, 'A justificativa precisa de ao menos 15 caracteres.')
      .max(255, 'A justificativa passa de 255 caracteres.'),
  })
  .strict()

export type CancelSaleInvoiceInput = z.infer<typeof cancelSaleInvoiceInputSchema>

export const invoiceCancellationSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('cancelled'),
      accessKey: accessKeySchema,
      /** Protocolo do evento de cancelamento, a prova de que ele ocorreu. */
      protocol: z.string().min(1),
      xml: z.string().min(1),
      cancelledAt: dateTimeSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('rejected'),
      rejection: invoiceRejectionSchema,
    })
    .strict(),
])

export type InvoiceCancellation = z.infer<typeof invoiceCancellationSchema>
