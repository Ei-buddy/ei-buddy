import { InMemoryAuditTrail } from '../audit/fakes.js'
import type { ReceivableOutput, ReceivableStatus } from '@na-regua/contracts'
import type { CompanyId, UserId } from '../context.js'
import type {
  ChargeLog,
  ManualReceivableTransaction,
  ManualReceivableUnitOfWork,
  NewManualReceivable,
  ReceivableQueries,
} from '../ports/receivable-repository.js'

/**
 * Recebiveis em memoria, para teste do caso de uso.
 *
 * Aplica o filtro por empresa e o de situacao **de verdade**, como o SQL. Um
 * falso que devolvesse tudo faria o teste de isolamento medir o vazio, e
 * deixaria passar um caso de uso que esquecesse de pedir so os abertos — o
 * defeito apareceria como "a lista mostra contas que ja foram recebidas", na
 * loja com historico, que e a que menos pode desconfiar do numero.
 */
export class InMemoryReceivables implements ReceivableQueries, ChargeLog {
  private readonly registros: (ReceivableOutput & { companyId: CompanyId })[] = []
  private sequencia = 0

  /** Acrescenta um recebivel. Tudo tem padrao menos o que o teste quer dizer. */
  adicionar(
    companyId: CompanyId,
    dados: Partial<ReceivableOutput> & { dueDate: string },
  ): ReceivableOutput {
    this.sequencia += 1
    const gravado = {
      id: `rec-${this.sequencia}`,
      companyId,
      saleId: null,
      customerId: null,
      customerName: null,
      description: 'Venda no balcao',
      amountCents: 10_000,
      netAmountCents: 10_000,
      settledAmountCents: 0,
      installmentNumber: 1,
      installmentCount: 1,
      status: 'open' as ReceivableStatus,
      createdAt: '2026-09-01T12:00:00.000Z',
      lastChargedAt: null,
      lastChargeChannel: null,
      ...dados,
    }
    this.registros.push(gravado)
    return gravado
  }

  async recordCharge(entrada: Parameters<ChargeLog['recordCharge']>[0]) {
    const previous: number[] = []
    for (const [i, r] of this.registros.entries()) {
      if (r.companyId !== entrada.companyId || !entrada.receivableIds.includes(r.id)) continue
      const isSameChannel = r.lastChargeChannel === entrada.channel && r.lastChargedAt !== null
      previous.push(isSameChannel ? Date.parse(r.lastChargedAt!) : 0)
      this.registros[i] = {
        ...r,
        lastChargedAt: entrada.at.toISOString(),
        lastChargeChannel: entrada.channel,
      }
    }
    const oldest = Math.min(...previous)
    return { previousAt: oldest === 0 ? null : new Date(oldest) }
  }

  async list(
    companyId: CompanyId,
    criterio: {
      readonly status: readonly ReceivableStatus[]
      readonly customerId?: string
      readonly maisRecentes?: number
    },
  ): Promise<readonly ReceivableOutput[]> {
    const lidos = this.registros
      .filter((r) => r.companyId === companyId)
      .filter((r) => criterio.status.length === 0 || criterio.status.includes(r.status))
      .filter((r) => criterio.customerId === undefined || r.customerId === criterio.customerId)
      /* Ordena como o SQL (`ORDER BY due_date`): um falso sem isso deixaria
         passar uma consulta sem ordenacao. */
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
      .map(({ companyId: _omitido, ...resto }) => resto)
    return criterio.maisRecentes === undefined
      ? lidos
      : lidos.reverse().slice(0, criterio.maisRecentes)
  }
}

type GuardadaManual = ReceivableOutput & {
  readonly companyId: CompanyId
  readonly createdBy: UserId
  readonly isCustomerDebt: boolean
}

/**
 * Recebivel avulso em memoria, com rollback e filtro por empresa de verdade —
 * mesmo criterio de `InMemoryPayables`.
 *
 * Classe PROPRIA, e nao um metodo a mais em `InMemoryReceivables`: aquela
 * classe implementa a porta de LEITURA usada por varios testes ja escritos, e
 * um construtor pedindo uma trilha (como a escrita exige, via `NR-087`)
 * quebraria todos eles.
 */
export class InMemoryManualReceivables implements ManualReceivableUnitOfWork {
  private readonly registros: GuardadaManual[] = []
  private sequencia = 0

  constructor(readonly trilha: InMemoryAuditTrail) {}

  todas(companyId: CompanyId): readonly ReceivableOutput[] {
    return this.registros.filter((r) => r.companyId === companyId)
  }

  async transaction<T>(
    companyId: CompanyId,
    fn: (tx: ManualReceivableTransaction) => Promise<T>,
  ): Promise<T> {
    const trilhaAntes = this.trilha.marcaDeTransacao()
    const antes = [...this.registros]
    const sequenciaAntes = this.sequencia

    try {
      return await fn(this.escopo(companyId))
    } catch (erro) {
      this.trilha.desfazerAte(trilhaAntes)
      this.registros.length = 0
      this.registros.push(...antes)
      this.sequencia = sequenciaAntes
      throw erro
    }
  }

  private readonly saldos = new Map<string, number>()

  /** Simula uma baixa ja registrada — so para os testes de correcao (NR-150). */
  simularBaixa(id: string, cents: number): void {
    const i = this.registros.findIndex((r) => r.id === id)
    this.registros[i] = { ...this.registros[i]!, settledAmountCents: cents }
  }

  /** Simula um recebivel nascido de venda — so para os testes de correcao (NR-150). */
  simularDeVenda(id: string, saleId: string): void {
    const i = this.registros.findIndex((r) => r.id === id)
    this.registros[i] = { ...this.registros[i]!, saleId }
  }

  /** Quanto o cliente deve, segundo o que esta transacao somou. */
  saldoDe(customerId: string): number {
    return this.saldos.get(customerId) ?? 0
  }

  private escopo(_companyId: CompanyId): ManualReceivableTransaction {
    return {
      record: (entrada) => this.trilha.record(entrada),

      insert: async (novo: NewManualReceivable) => {
        this.sequencia += 1
        const gravado: GuardadaManual = {
          id: `rec-${this.sequencia}`,
          companyId: novo.companyId,
          saleId: null,
          customerId: novo.customerId,
          customerName: null,
          description: novo.description,
          amountCents: novo.amountCents,
          netAmountCents: novo.amountCents,
          settledAmountCents: 0,
          dueDate: novo.dueDate,
          installmentNumber: 1,
          installmentCount: 1,
          status: 'open',
          createdAt: novo.createdAt.toISOString(),
          lastChargedAt: null,
          lastChargeChannel: null,
          createdBy: novo.createdBy,
          isCustomerDebt: novo.isCustomerDebt,
        }
        this.registros.push(gravado)
        return gravado
      },

      /** O saldo devedor do cliente — RF-013. */
      adjustCustomerBalance: async (customerId, deltaCents) => {
        this.saldos.set(customerId, (this.saldos.get(customerId) ?? 0) + deltaCents)
      },

      findForChange: async (empresa, id) => {
        const r = this.registros.find((x) => x.companyId === empresa && x.id === id)
        return r === undefined ? null : { receivable: r, isCustomerDebt: r.isCustomerDebt }
      },

      update: async (empresa, id, mudancas) => {
        const i = this.registros.findIndex((x) => x.companyId === empresa && x.id === id)
        const atual = this.registros[i]!
        const definidas = Object.fromEntries(
          Object.entries(mudancas).filter(([, v]) => v !== undefined),
        )
        this.registros[i] = {
          ...atual,
          ...definidas,
          /* Avulso nao tem tarifa: o liquido acompanha o bruto. */
          netAmountCents: mudancas.amountCents ?? atual.netAmountCents,
        }
        return this.registros[i]!
      },

      cancel: async (empresa, id) => {
        const i = this.registros.findIndex((x) => x.companyId === empresa && x.id === id)
        this.registros[i] = { ...this.registros[i]!, status: 'cancelled' }
        return this.registros[i]!
      },
    }
  }
}
