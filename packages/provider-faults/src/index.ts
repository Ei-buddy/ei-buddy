import { criarProvedorDeAssinaturaAsaas, type FakeSubscriptionProvider } from '@na-regua/billing'
import { ErroDeIntegracao, type ServiceInvoiceResult } from '@na-regua/contracts'
import type { EnvioDeEmail } from '@na-regua/email'
import {
  criarEmissorFocusNfe,
  criarEmissorNfsenFocus,
  InMemoryInvoiceStore,
  type EmissorNfsen,
  type NotaGuardada,
  type ProviderPassage,
} from '@na-regua/fiscal'
import { criarGatewayAsaas, type FakePaymentGateway } from '@na-regua/payments'
import { createProviderGate } from './provider-gate.js'
import { httpFailure, smtpFailure } from './real-failures.js'

/**
 * Queda e lentidao nos provedores FALSOS — NR-422, spec 015 FR-013.
 *
 * So a `composition.ts` da api e do worker carrega isto, por `import()`, e so
 * fora de producao com `PROVIDER_FAULTS=1`. A imagem de deploy nao tem esta
 * pasta. Quem liga e desliga a falha e o teste, por `./control`.
 */

export type FaultyPayments = Pick<
  FakePaymentGateway,
  | 'createPixCharge'
  | 'getPixCharge'
  | 'createBoletoCharge'
  | 'tokenizeCard'
  | 'createCardCharge'
  | 'createPaymentLink'
  | 'refund'
  | 'fetchFeeQuotes'
  | 'readWebhook'
>

export type FaultyBilling = Pick<
  FakeSubscriptionProvider,
  | 'createSubscription'
  | 'cancelSubscription'
  | 'readWebhook'
  | 'ensureCustomer'
  | 'openInvoice'
  | 'invoiceStatus'
  | 'settledInvoices'
  | 'referenceOf'
  | 'discountFirstInvoice'
  | 'changePlan'
>

type ServiceInvoiceQueries = Pick<EmissorNfsen, 'consult' | 'cancel'>

/** Quem grava o extrato importado. O mesmo formato da porta de `core`. */
type StatementWriter<Row> = {
  insertIgnoringDuplicates(rows: readonly Row[]): Promise<number>
}

export type ProviderFaults = {
  payments(fake: FakePaymentGateway): FaultyPayments
  billing(fake: FakeSubscriptionProvider): FaultyBilling
  /** So envolve o envio que escreve no log; o SMTP de verdade passa como esta. */
  email(email: EnvioDeEmail): EnvioDeEmail
  /** NFC-e: entra DENTRO do falso, entre a SEFAZ dele e a guarda no banco. */
  readonly invoices: ProviderPassage
  serviceInvoices(fake: EmissorNfsen): EmissorNfsen
  serviceInvoiceQueries(fake: ServiceInvoiceQueries): ServiceInvoiceQueries
  bankStatements<Row extends { readonly companyId: string }>(
    writer: StatementWriter<Row>,
  ): StatementWriter<Row>
  close(): void
}

/* Credencial que so existe para o adapter chegar ate a rede, que esta trocada. */
const FISCAL_CREDENTIALS = {
  tokenDe: async () => 'token-inexistente',
  cnpjDe: async () => '11222333000181',
}

/** O cancelamento real procura a nota antes de ir a rede; aqui ele sempre acha. */
class EveryInvoiceStore extends InMemoryInvoiceStore {
  override async findByAccessKey(companyId: string): Promise<NotaGuardada> {
    return {
      companyId,
      saleId: 'venda',
      resultado: { status: 'rejected', rejection: { code: '0', message: '' } },
    }
  }
}

/** Igual ao prazo dos outros provedores: o banco ainda nao tem adapter de rede. */
const BANK_TIMEOUT_MS = 15_000

export function createProviderFaults(options: { readonly redisUrl: string }): ProviderFaults {
  /* Repete a recusa do ambiente de proposito: sao camadas, e nao confianca. */
  if (process.env.NODE_ENV === 'production') {
    throw new Error('A falha simulada dos provedores nao existe em producao.')
  }

  const gate = createProviderGate(options.redisUrl)

  const realGateway = (fetch: typeof globalThis.fetch) =>
    criarGatewayAsaas({
      ambiente: 'sandbox',
      credenciais: { apiKeyDaEmpresa: async () => 'chave-inexistente' },
      fetch,
    })
  const realSubscriptions = (fetch: typeof globalThis.fetch) =>
    criarProvedorDeAssinaturaAsaas({ ambiente: 'sandbox', apiKey: 'chave-inexistente', fetch })
  const realInvoices = (fetch: typeof globalThis.fetch) =>
    criarEmissorFocusNfe({
      ambiente: 'homologacao',
      credenciais: FISCAL_CREDENTIALS,
      store: new EveryInvoiceStore(),
      fetch,
    })
  const realServiceInvoices = (fetch: typeof globalThis.fetch) =>
    criarEmissorNfsenFocus({
      ambiente: 'homologacao',
      credenciais: FISCAL_CREDENTIALS,
      fetch,
    })

  const serviceInvoiceQueries = (fake: ServiceInvoiceQueries): ServiceInvoiceQueries => ({
    consult: (r) =>
      gate.through<ServiceInvoiceResult | undefined>(
        'fiscal',
        [r.companyId],
        () => fake.consult(r),
        httpFailure((fetch) => realServiceInvoices(fetch).consult(r)),
      ),
    cancel: (r) =>
      gate.through(
        'fiscal',
        [r.companyId],
        () => fake.cancel(r),
        httpFailure((fetch) => realServiceInvoices(fetch).cancel(r)),
      ),
  })

  return {
    payments: (fake) => {
      const through = <T>(
        companyId: string,
        process: () => Promise<T>,
        callReal: (real: ReturnType<typeof realGateway>) => Promise<T>,
      ) =>
        gate.through(
          'payments',
          [companyId],
          process,
          httpFailure((fetch) => callReal(realGateway(fetch))),
        )
      return {
        createPixCharge: (r) =>
          through(
            r.companyId,
            () => fake.createPixCharge(r),
            (real) => real.createPixCharge(r),
          ),
        getPixCharge: (r) =>
          through(
            r.companyId,
            () => fake.getPixCharge(r),
            (real) => real.getPixCharge(r),
          ),
        createBoletoCharge: (r) =>
          through(
            r.companyId,
            () => fake.createBoletoCharge(r),
            (real) => real.createBoletoCharge(r),
          ),
        tokenizeCard: (r) =>
          through(
            r.companyId,
            () => fake.tokenizeCard(r),
            (real) => real.tokenizeCard(r),
          ),
        createCardCharge: (r) =>
          through(
            r.companyId,
            () => fake.createCardCharge(r),
            (real) => real.createCardCharge(r),
          ),
        createPaymentLink: (r) =>
          through(
            r.companyId,
            () => fake.createPaymentLink(r),
            (real) => real.createPaymentLink(r),
          ),
        refund: (r) =>
          through(
            r.companyId,
            () => fake.refund(r),
            (real) => real.refund(r),
          ),
        fetchFeeQuotes: (r) =>
          through(
            r.companyId,
            () => fake.fetchFeeQuotes(r),
            (real) => real.fetchFeeQuotes(r),
          ),
        /* Ler o aviso nao passa pela rede. */
        readWebhook: (body, signature) => fake.readWebhook(body, signature),
      }
    },

    billing: (fake) => {
      /* Quase toda chamada traz so o id da recorrencia, e o teste conhece a loja. */
      const companyOf = new Map<string, string>()
      const through = <T>(
        targets: readonly string[],
        process: () => Promise<T>,
        callReal: (real: ReturnType<typeof realSubscriptions>) => Promise<T>,
      ) =>
        gate.through(
          'billing',
          targets,
          process,
          httpFailure((fetch) => callReal(realSubscriptions(fetch))),
        )
      const ofSubscription = (id: string): string[] => {
        const companyId = companyOf.get(id)
        return companyId === undefined ? [] : [companyId]
      }
      return {
        ensureCustomer: (r) =>
          through(
            [r.companyId],
            () => fake.ensureCustomer(r),
            (real) => real.ensureCustomer(r),
          ),
        createSubscription: (r) =>
          through(
            [r.companyId],
            async () => {
              const created = await fake.createSubscription(r)
              companyOf.set(created.providerSubscriptionId, r.companyId)
              return created
            },
            (real) => real.createSubscription(r),
          ),
        cancelSubscription: (r) =>
          through(
            [r.companyId],
            () => fake.cancelSubscription(r),
            (real) => real.cancelSubscription(r),
          ),
        openInvoice: (id) =>
          through(
            ofSubscription(id),
            () => fake.openInvoice(id),
            (real) => real.openInvoice(id),
          ),
        invoiceStatus: (id, invoiceId) =>
          through(
            ofSubscription(id),
            () => fake.invoiceStatus(id, invoiceId),
            (real) => real.invoiceStatus(id, invoiceId),
          ),
        settledInvoices: (id) =>
          through(
            ofSubscription(id),
            () => fake.settledInvoices(id),
            (real) => real.settledInvoices(id),
          ),
        referenceOf: (id) =>
          through(
            ofSubscription(id),
            () => fake.referenceOf(id),
            (real) => real.referenceOf(id),
          ),
        discountFirstInvoice: (id, finalCents) =>
          through(
            ofSubscription(id),
            () => fake.discountFirstInvoice(id, finalCents),
            (real) => real.discountFirstInvoice(id, finalCents),
          ),
        changePlan: (id, plan) =>
          through(
            ofSubscription(id),
            () => fake.changePlan(id, plan),
            (real) => real.changePlan(id, plan),
          ),
        readWebhook: (body, signature) => fake.readWebhook(body, signature),
      }
    },

    email: (email) => {
      if (email.mode !== 'log') return email
      const through = <T>(targets: readonly string[], call: (email: EnvioDeEmail) => Promise<T>) =>
        gate.through('email', targets, () => call(email), smtpFailure(call))
      return {
        mode: email.mode,
        send: (message) => through([message.to], (e) => e.send(message)),
        enviarOuFalhar: (message) => through([message.to], (e) => e.enviarOuFalhar(message)),
        test: (to) => through([to], (e) => e.test(to)),
        /* Nao tem destinatario: so a queda geral o alcanca. */
        conferir: () => through([], (e) => e.conferir()),
      }
    },

    invoices: {
      issue: (r, reply) =>
        gate.through(
          'fiscal',
          [r.companyId],
          reply,
          httpFailure((fetch) => realInvoices(fetch).issue(r)),
        ),
      consult: (r, reply) =>
        gate.through(
          'fiscal',
          [r.companyId],
          reply,
          httpFailure((fetch) => realInvoices(fetch).consult(r)),
        ),
      cancel: (r, reply) =>
        gate.through(
          'fiscal',
          [r.companyId],
          reply,
          httpFailure((fetch) => realInvoices(fetch).cancel(r)),
        ),
    },

    serviceInvoiceQueries,
    serviceInvoices: (fake) => ({
      ...serviceInvoiceQueries(fake),
      issue: (r) =>
        gate.through(
          'fiscal',
          [r.companyId],
          () => fake.issue(r),
          httpFailure((fetch) => realServiceInvoices(fetch).issue(r)),
        ),
    }),

    bankStatements: (writer) => ({
      insertIgnoringDuplicates: (rows) => {
        const company = rows[0]?.companyId
        return gate.through(
          'banking',
          company === undefined ? [] : [company],
          () => writer.insertIgnoringDuplicates(rows),
          httpFailure((fetch) => callBank(fetch)),
        )
      },
    }),

    close: () => gate.close(),
  }
}

/**
 * O banco que ainda nao existe. O extrato entra por arquivo, sem rede (NR-047), e
 * nao ha erro verdadeiro para copiar: vale o formato comum das integracoes.
 */
async function callBank(fetch: typeof globalThis.fetch): Promise<never> {
  try {
    await fetch('https://banco.invalid', { signal: AbortSignal.timeout(BANK_TIMEOUT_MS) })
  } catch (error) {
    throw new ErroDeIntegracao('O banco não respondeu.', {
      provedor: 'banco',
      operacao: 'importar extrato',
      resposta: error instanceof Error ? error.message : String(error),
    })
  }
  throw new Error('O banco simulado nunca responde.')
}
