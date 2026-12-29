import type {
  Address,
  CompanyOutput,
  CustomerContactOutput,
  CustomerListItem,
  CustomerOutput,
  CustomerSummaryOutput,
  ProductOutput,
} from '@na-regua/contracts'
import type { CompanyId, UserId } from '../context.js'
import type { CepAddress, CepLookup } from '../ports/cep-lookup.js'
import type { CnpjCompany, CnpjLookup } from '../ports/cnpj-lookup.js'
import type { CustomerContactRepository, NewCustomerContact } from '../ports/customer-contacts.js'
import type {
  CompanyChanges,
  CompanyRepository,
  CompanyUpdate,
  CustomerPatch,
  CustomerRepository,
  NewCompany,
  NewCustomer,
  NewProduct,
  ProductPatch,
  ProductRepository,
} from '../ports/registration-repositories.js'
import { isCompanyDataComplete } from './company-data.js'

/**
 * Repositorios em memoria para teste dos casos de uso de cadastro.
 *
 * Aplicam o filtro por empresa **de verdade**, como os da agenda: sem isso, um
 * caso de uso que esquecesse o `companyId` passaria no teste e vazaria dado em
 * producao. O falso que so guarda e devolve nao protege de nada.
 */

/**
 * Endereco de entrada -> endereco de saida, campo a campo.
 *
 * `undefined` vira `null`, e endereco ausente vira os sete campos nulos: a
 * tela distingue "nao informou" de "o campo nao existe", e um `undefined`
 * solto faria a ficha desenhar buracos em vez de "Nao informado".
 */
const paraEnderecoDeSaida = (a: Address | undefined): CompanyOutput['address'] => ({
  zipCode: a?.zipCode ?? null,
  street: a?.street ?? null,
  number: a?.number ?? null,
  complement: a?.complement ?? null,
  district: a?.district ?? null,
  city: a?.city ?? null,
  state: a?.state ?? null,
})

export class InMemoryCompanyRepository implements CompanyRepository {
  readonly registros = new Map<string, CompanyOutput>()
  /**
   * Coordenada por empresa — ADR-0008. Fora de `CompanyOutput` de proposito
   * (nunca sai em nenhum contrato publico), entao o falso guarda a parte num
   * mapa a mais, so para o teste que quiser inspecionar o que foi gravado.
   */
  readonly coordinates = new Map<string, { latitude: number; longitude: number } | null>()
  private sequencia = 0
  /** A `data_completed_at` do banco: marcada uma vez, nao sai mais. */
  private readonly completed = new Set<string>()

  async create(company: NewCompany): Promise<CompanyOutput> {
    this.sequencia += 1
    const gravada: CompanyOutput = {
      id: `emp-${this.sequencia}`,
      legalName: company.legalName,
      /* O output nao tem nome fantasia opcional: sem ele, o proprio nome
         cumpre o papel na tela. */
      tradeName: company.tradeName ?? company.legalName,
      cnpj: company.cnpj,
      email: company.email,
      phone: company.phone,
      /* `undefined` na entrada vira `null` na saida: "nao informou" e um
         valor, e nao um campo que sumiu. */
      stateRegistration: company.stateRegistration ?? null,
      municipalRegistration: company.municipalRegistration ?? null,
      businessSegment: company.businessSegment ?? null,
      nationalServiceCode: company.nationalServiceCode ?? null,
      issRatePercent: company.issRatePercent ?? null,
      address: paraEnderecoDeSaida(company.address),
      createdAt: company.createdAt.toISOString(),
    }
    this.registros.set(gravada.id, gravada)
    if (isCompanyDataComplete(gravada)) this.completed.add(gravada.id)
    if (company.coordinates !== undefined) this.coordinates.set(gravada.id, company.coordinates)
    return gravada
  }

  async findById(companyId: CompanyId): Promise<CompanyOutput | undefined> {
    return this.registros.get(companyId)
  }

  /**
   * Campo ausente fica como esta.
   *
   * O falso aplica a regra DE VERDADE, e nao um `{ ...atual, ...mudancas }`
   * cru: com o spread, um `address: undefined` explicito apagaria o endereco
   * inteiro, e o caso de uso passaria no teste enquanto o repositorio de
   * verdade — que so escreve o que veio — faria outra coisa.
   */
  async update(companyId: CompanyId, mudancas: CompanyChanges): Promise<CompanyUpdate> {
    const atual = this.registros.get(companyId)
    if (atual === undefined) {
      throw new Error(`empresa ${companyId} nao encontrada`)
    }

    const atualizada: CompanyOutput = {
      ...atual,
      ...(mudancas.legalName === undefined ? {} : { legalName: mudancas.legalName }),
      ...(mudancas.tradeName === undefined ? {} : { tradeName: mudancas.tradeName }),
      ...(mudancas.email === undefined ? {} : { email: mudancas.email }),
      ...(mudancas.phone === undefined ? {} : { phone: mudancas.phone }),
      ...(mudancas.stateRegistration === undefined
        ? {}
        : { stateRegistration: mudancas.stateRegistration }),
      ...(mudancas.municipalRegistration === undefined
        ? {}
        : { municipalRegistration: mudancas.municipalRegistration }),
      ...(mudancas.businessSegment === undefined
        ? {}
        : { businessSegment: mudancas.businessSegment }),
      ...(mudancas.nationalServiceCode === undefined
        ? {}
        : { nationalServiceCode: mudancas.nationalServiceCode }),
      ...(mudancas.issRatePercent === undefined ? {} : { issRatePercent: mudancas.issRatePercent }),
      ...(mudancas.address === undefined ? {} : { address: paraEnderecoDeSaida(mudancas.address) }),
    }

    this.registros.set(companyId, atualizada)
    if (mudancas.coordinates !== undefined) this.coordinates.set(companyId, mudancas.coordinates)
    const hasCompletedData = !this.completed.has(companyId) && isCompanyDataComplete(atualizada)
    if (hasCompletedData) this.completed.add(companyId)
    return { company: atualizada, hasCompletedData }
  }

  async cnpjTaken(cnpj: string): Promise<boolean> {
    /* Atravessa tenants de proposito — um CNPJ e uma empresa no pais inteiro.
       Devolve apenas se existe, nunca a linha (RF-002). */
    return [...this.registros.values()].some((e) => e.cnpj === cnpj)
  }
}

/**
 * Busca de CEP em memoria — ADR-0008. `registrar` semeia o que o teste
 * precisa; CEP nao semeado devolve `undefined`, como o provedor real faria
 * para um CEP inexistente.
 */
export class InMemoryCepLookup implements CepLookup {
  private readonly registros = new Map<string, CepAddress>()

  registrar(cep: string, endereco: CepAddress): void {
    this.registros.set(cep, endereco)
  }

  async lookup(cep: string): Promise<CepAddress | undefined> {
    return this.registros.get(cep)
  }
}

/**
 * Consulta de CNPJ em memoria. Mesma forma do fake de CEP, de proposito: os
 * dois respondem a mesma pergunta ("o provedor conhece isto?") e um CNPJ nao
 * semeado devolve `undefined`, como o provedor real faria.
 */
export class InMemoryCnpjLookup implements CnpjLookup {
  private readonly registros = new Map<string, CnpjCompany>()

  registrar(cnpj: string, empresa: CnpjCompany): void {
    this.registros.set(cnpj, empresa)
  }

  async lookup(cnpj: string): Promise<CnpjCompany | undefined> {
    return this.registros.get(cnpj)
  }
}

export class InMemoryCustomerRepository implements CustomerRepository {
  private readonly registros = new Map<string, CustomerOutput & { companyId: CompanyId }>()
  private sequencia = 0

  async create(customer: NewCustomer): Promise<CustomerOutput> {
    this.sequencia += 1
    const gravado = {
      id: `cli-${this.sequencia}`,
      companyId: customer.companyId,
      name: customer.name,
      document: customer.document ?? null,
      phone: customer.phone ?? null,
      email: customer.email ?? null,
      notes: customer.notes ?? null,
      walletLimitCents: customer.walletLimitCents ?? 0,
      /* Nao deve nada e zero, nao nulo: nulo obrigaria todo calculo de fiado
         a tratar ausencia. */
      tradeName: customer.tradeName ?? null,
      walletBalanceCents: 0,
      /* O endereco do que veio, campo a campo: `undefined` na entrada vira
         `null` na saida, porque "nao informou" e um valor e nao um buraco. */
      address: {
        zipCode: customer.address?.zipCode ?? null,
        street: customer.address?.street ?? null,
        number: customer.address?.number ?? null,
        complement: customer.address?.complement ?? null,
        district: customer.address?.district ?? null,
        city: customer.address?.city ?? null,
        state: customer.address?.state ?? null,
      },
      createdAt: customer.createdAt.toISOString(),
      /* Cliente nasce sem pedido de exclusao atendido — RF-127. */
      anonymizedAt: null,
      /* E nasce na lista. */
      deletedAt: null,
    }
    this.registros.set(gravado.id, gravado)
    return this.semTenant(gravado)
  }

  async findById(companyId: CompanyId, customerId: string): Promise<CustomerOutput | undefined> {
    const achado = this.registros.get(customerId)
    /* De outra empresa e o mesmo que inexistente — nunca um erro que confirme
       que o cliente existe em algum lugar. */
    return achado?.companyId === companyId ? this.semTenant(achado) : undefined
  }

  async findSimilar(
    companyId: CompanyId,
    criteria: { phone?: string | undefined; document?: string | undefined },
  ): Promise<readonly CustomerOutput[]> {
    if (criteria.phone === undefined && criteria.document === undefined) return []

    /* Excluido nao conta como parecido: cadastrar de novo alguem que saiu da
       lista e o caminho normal, e oferecer "ja existe" ali confundiria. */
    return [...this.registros.values()]
      .filter((c) => c.companyId === companyId && c.deletedAt === null)
      .filter(
        (c) =>
          (criteria.phone !== undefined && c.phone === criteria.phone) ||
          (criteria.document !== undefined && c.document === criteria.document),
      )
      .map((c) => this.semTenant(c))
  }

  /** `companyId` nao sai do repositorio: e do contexto, nao da resposta. */
  /**
   * A lista, com o historico que a tela mostra.
   *
   * O falso NAO guarda venda, entao o historico volta zerado — e isso e
   * honesto: quem testa a lista com este falso esta testando a paginacao, o
   * filtro e o isolamento, e nao a agregacao de compras, que so o banco faz.
   *
   * Corta a pagina DEPOIS de contar, como o SQL: contar sobre a pagina daria
   * `total` sempre igual ao tamanho dela, e a tela nunca ofereceria a proxima.
   */
  async list(
    companyId: CompanyId,
    criterio: {
      readonly termo?: string
      readonly filtro: 'todos' | 'inativos' | 'fiado'
      readonly diasParaInativo: number
      readonly hoje: Date
      readonly offset: number
      readonly limite: number
    },
  ): Promise<{ readonly clientes: readonly CustomerListItem[]; readonly total: number }> {
    const termo = criterio.termo?.trim().toLowerCase() ?? ''

    const casam = [...this.registros.values()]
      .filter((c) => c.companyId === companyId && c.deletedAt === null)
      .filter(
        (c) =>
          termo === '' ||
          c.name.toLowerCase().includes(termo) ||
          (c.document ?? '').includes(termo) ||
          (c.phone ?? '').includes(termo),
      )
      /* Sem venda no falso, "inativo" e todo mundo e "fiado" e quem tem saldo. */
      .filter((c) => (criterio.filtro === 'fiado' ? c.walletBalanceCents > 0 : true))
      .sort((a, b) => a.name.localeCompare(b.name))

    return {
      total: casam.length,
      clientes: casam.slice(criterio.offset, criterio.offset + criterio.limite).map((c) => ({
        ...this.semTenant(c),
        lastSaleOn: null,
        salesCount: 0,
        totalSpentCents: 0,
      })),
    }
  }

  /**
   * O resumo do topo — NR-211. Sem venda no falso, todo cliente e inativo
   * (nunca comprou), como no filtro da lista acima.
   */
  async summary(companyId: CompanyId): Promise<CustomerSummaryOutput> {
    const meus = [...this.registros.values()].filter(
      (c) => c.companyId === companyId && c.deletedAt === null,
    )
    const devendo = meus.filter((c) => c.walletBalanceCents > 0)
    return {
      total: meus.length,
      withBalance: {
        count: devendo.length,
        balanceCents: devendo.reduce((t, c) => t + c.walletBalanceCents, 0),
      },
      inactive: meus.length,
    }
  }

  async search(
    companyId: CompanyId,
    criterio: { readonly termo?: string; readonly limite: number },
  ): Promise<readonly CustomerOutput[]> {
    const termo = criterio.termo?.trim().toLowerCase() ?? ''

    return [...this.registros.values()]
      .filter((c) => c.companyId === companyId && c.deletedAt === null)
      .filter(
        (c) =>
          termo === '' ||
          c.name.toLowerCase().includes(termo) ||
          (c.document ?? '').includes(termo) ||
          (c.phone ?? '').includes(termo),
      )
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, criterio.limite)
      .map((c) => this.semTenant(c))
  }

  /**
   * Edita so o que veio — RF-009.
   *
   * `?? atual` campo a campo, que e o `COALESCE` do SQL escrito em JavaScript:
   * ausente nao mexe. Espalhar o patch com `{ ...atual, ...patch }` daria o
   * mesmo resultado hoje e mentiria amanha — bastaria o contrato passar a
   * aceitar `null` para o espalhamento gravar nulo onde o banco manteria o
   * valor.
   */
  async update(
    companyId: CompanyId,
    customerId: string,
    patch: CustomerPatch,
    _updatedBy: UserId,
  ): Promise<CustomerOutput | undefined> {
    const atual = this.registros.get(customerId)
    if (atual === undefined || atual.companyId !== companyId) return undefined

    const e = patch.address

    const atualizado = {
      ...atual,
      name: patch.name ?? atual.name,
      tradeName: patch.tradeName ?? atual.tradeName,
      document: patch.document ?? atual.document,
      phone: patch.phone ?? atual.phone,
      email: patch.email ?? atual.email,
      notes: patch.notes ?? atual.notes,
      walletLimitCents: patch.walletLimitCents ?? atual.walletLimitCents,
      address: {
        zipCode: e?.zipCode ?? atual.address.zipCode,
        street: e?.street ?? atual.address.street,
        number: e?.number ?? atual.address.number,
        complement: e?.complement ?? atual.address.complement,
        district: e?.district ?? atual.address.district,
        city: e?.city ?? atual.address.city,
        state: e?.state ?? atual.address.state,
      },
    }

    this.registros.set(customerId, atualizado)
    return this.semTenant(atualizado)
  }

  /**
   * Exclui ou reativa — RF-009.
   *
   * `findById` continua achando o excluido de proposito, como no banco: e a
   * ficha dele que carrega o botao de reativar.
   */
  async setDeletedAt(
    companyId: CompanyId,
    customerId: string,
    deletedAt: Date | null,
    _updatedBy: UserId,
  ): Promise<boolean> {
    const achado = this.registros.get(customerId)
    if (achado === undefined || achado.companyId !== companyId) return false

    this.registros.set(customerId, {
      ...achado,
      deletedAt: deletedAt === null ? null : deletedAt.toISOString(),
    })
    return true
  }

  /** Ajusta saldo em carteira nos testes — o cadastro nasce zerado de proposito. */
  definirSaldoCarteira(customerId: string, walletBalanceCents: number): void {
    const registro = this.registros.get(customerId)
    if (registro !== undefined) {
      this.registros.set(customerId, { ...registro, walletBalanceCents })
    }
  }

  private semTenant(registro: CustomerOutput & { companyId: CompanyId }): CustomerOutput {
    const { companyId: _omitido, ...resto } = registro
    return resto
  }
}

export class InMemoryProductRepository implements ProductRepository {
  private readonly registros = new Map<
    string,
    ProductOutput & { companyId: CompanyId; deletedAt: string | null }
  >()
  private sequencia = 0

  async create(product: NewProduct): Promise<ProductOutput> {
    this.sequencia += 1
    const gravado = {
      id: `prod-${this.sequencia}`,
      companyId: product.companyId,
      description: product.description,
      barcode: product.barcode ?? null,
      internalCode: product.internalCode,
      unitOfMeasure: product.unitOfMeasure,
      salePriceCents: product.salePriceCents,
      costPriceCents: product.costPriceCents,
      taxRate: product.taxRate ?? null,
      ncm: product.ncm,
      cfop: product.cfop,
      taxSituationCode: product.taxSituationCode,
      nbsCode: product.nbsCode,
      stock: 0,
      minStock: product.minStock,
      category: product.category ?? null,
      supplier: product.supplier ?? null,
      photoId: product.photoId,
      isActive: true,
      deletedAt: null as string | null,
    }
    this.registros.set(gravado.id, gravado)
    return this.semTenant(gravado)
  }

  async findByBarcode(companyId: CompanyId, barcode: string): Promise<ProductOutput | undefined> {
    const achado = [...this.registros.values()].find(
      (p) => p.companyId === companyId && p.barcode === barcode && p.deletedAt === null,
    )
    /* De outra empresa e o mesmo que inexistente. */
    return achado ? this.semTenant(achado) : undefined
  }

  async findById(companyId: CompanyId, productId: string): Promise<ProductOutput | undefined> {
    const achado = this.registros.get(productId)
    /* Filtra por empresa de verdade: um falso que ignorasse isso faria o teste
       de isolamento medir o vazio. Produto excluido some da leitura vigente. */
    return achado?.companyId === companyId && achado.deletedAt === null
      ? this.semTenant(achado)
      : undefined
  }

  async findByIdIncludingDeleted(
    companyId: CompanyId,
    productId: string,
  ): Promise<ProductOutput | undefined> {
    const achado = this.registros.get(productId)
    return achado?.companyId === companyId ? this.semTenant(achado) : undefined
  }

  /**
   * Busca por descricao ou codigo, sem depender de caixa.
   *
   * O falso imita o LIMITE e a ORDEM do repositorio de verdade. Um falso que
   * devolvesse tudo, em qualquer ordem, deixaria passar um SQL sem `LIMIT` —
   * e o defeito so apareceria na loja com catalogo grande, que e a que menos
   * pode travar.
   */
  async search(
    companyId: CompanyId,
    criterio: { readonly termo?: string; readonly limite: number },
  ): Promise<readonly ProductOutput[]> {
    const termo = criterio.termo?.trim().toLowerCase() ?? ''

    return [...this.registros.values()]
      .filter((p) => p.companyId === companyId && p.deletedAt === null && p.isActive)
      .filter(
        (p) =>
          termo === '' ||
          p.description.toLowerCase().includes(termo) ||
          p.internalCode.toLowerCase().includes(termo) ||
          (p.barcode ?? '').includes(termo),
      )
      .sort((a, b) => a.description.localeCompare(b.description))
      .slice(0, criterio.limite)
      .map((p) => this.semTenant(p))
  }

  /**
   * O catalogo paginado, com o total que casa com o filtro.
   *
   * O falso corta a pagina DEPOIS de contar, como o SQL faz. Contar sobre a
   * pagina daria `total` igual a `products.length` sempre — e a tela mostraria
   * "24 de 24" para uma loja com 300 produtos, sem nunca oferecer a proxima
   * pagina. Um falso que erra assim faz o teste concordar com o defeito.
   */
  async listCatalog(
    companyId: CompanyId,
    criterio: {
      readonly termo?: string
      readonly stock: 'todos' | 'baixo' | 'esgotado'
      readonly situacao: 'ativos' | 'inativos'
      readonly offset: number
      readonly limite: number
    },
  ): Promise<{ readonly produtos: readonly ProductOutput[]; readonly total: number }> {
    const termo = criterio.termo?.trim().toLowerCase() ?? ''

    const casam = [...this.registros.values()]
      .filter((p) => p.companyId === companyId && p.deletedAt === null)
      .filter((p) => p.isActive === (criterio.situacao === 'ativos'))
      .filter(
        (p) =>
          termo === '' ||
          p.description.toLowerCase().includes(termo) ||
          p.internalCode.toLowerCase().includes(termo) ||
          (p.barcode ?? '').includes(termo),
      )
      .filter((p) => {
        if (criterio.stock === 'esgotado') return p.stock <= 0
        if (criterio.stock === 'baixo') return p.stock > 0 && p.stock < p.minStock
        return true
      })
      .sort((a, b) => a.description.localeCompare(b.description))

    return {
      total: casam.length,
      produtos: casam
        .slice(criterio.offset, criterio.offset + criterio.limite)
        .map((p) => this.semTenant(p)),
    }
  }

  async catalogSummary(companyId: CompanyId): Promise<{
    readonly total: number
    readonly belowMinimum: number
    readonly outOfStock: number
    readonly stockValueCents: number
  }> {
    const meus = [...this.registros.values()].filter(
      (p) => p.companyId === companyId && p.deletedAt === null && p.isActive,
    )

    return {
      total: meus.length,
      /* Abaixo do minimo e ESGOTADO sao contagens diferentes e nao se somam:
         um produto zerado tambem esta abaixo do minimo, e apresenta-los como
         parcelas de um total faria a tela contar o mesmo produto duas vezes. */
      belowMinimum: meus.filter((p) => p.stock < p.minStock).length,
      outOfStock: meus.filter((p) => p.stock <= 0).length,
      stockValueCents: meus.reduce((acc, p) => acc + p.stock * p.costPriceCents, 0),
    }
  }

  /**
   * Ajusta o saldo para os testes de catalogo.
   *
   * Existe porque `NewProduct` NAO tem `stock`, e isso e de proposito: o saldo
   * so muda por movimento de estoque (NR-023). Sem este atalho, testar o filtro
   * de "esgotados" exigiria montar a trilha de movimentos inteira dentro de um
   * teste que nao e sobre ela. Como `semearPadrao` no plano de contas.
   */
  definirEstoque(id: string, quantidade: number): void {
    const registro = this.registros.get(id)
    if (registro === undefined) throw new Error(`produto ${id} nao existe no falso`)
    this.registros.set(id, { ...registro, stock: quantidade })
  }

  async countAll(companyId: CompanyId): Promise<number> {
    /* Conta os apagados tambem: o codigo interno nao pode ser reusado. */
    return [...this.registros.values()].filter((p) => p.companyId === companyId).length
  }

  async listSuggestions(companyId: CompanyId): Promise<{
    readonly categories: readonly string[]
    readonly suppliers: readonly string[]
  }> {
    const meus = [...this.registros.values()].filter(
      (p) => p.companyId === companyId && p.deletedAt === null,
    )

    const distintosEmOrdem = (valores: (string | null)[]) =>
      [...new Set(valores.filter((v): v is string => v !== null))].sort((a, b) =>
        a.localeCompare(b),
      )

    return {
      categories: distintosEmOrdem(meus.map((p) => p.category)),
      suppliers: distintosEmOrdem(meus.map((p) => p.supplier)),
    }
  }

  async update(
    companyId: CompanyId,
    productId: string,
    patch: ProductPatch,
    _updatedBy: UserId,
  ): Promise<ProductOutput | undefined> {
    const atual = this.registros.get(productId)
    if (atual === undefined || atual.companyId !== companyId || atual.deletedAt !== null) {
      return undefined
    }

    const atualizado = {
      ...atual,
      description: patch.description ?? atual.description,
      barcode: patch.barcode !== undefined ? patch.barcode : atual.barcode,
      unitOfMeasure: patch.unitOfMeasure ?? atual.unitOfMeasure,
      salePriceCents: patch.salePriceCents ?? atual.salePriceCents,
      costPriceCents: patch.costPriceCents ?? atual.costPriceCents,
      taxRate: patch.taxRate !== undefined ? patch.taxRate : atual.taxRate,
      minStock: patch.minStock ?? atual.minStock,
      category: patch.category !== undefined ? patch.category : atual.category,
      supplier: patch.supplier !== undefined ? patch.supplier : atual.supplier,
      ncm: patch.ncm !== undefined ? patch.ncm : atual.ncm,
      cfop: patch.cfop !== undefined ? patch.cfop : atual.cfop,
      taxSituationCode:
        patch.taxSituationCode !== undefined ? patch.taxSituationCode : atual.taxSituationCode,
      nbsCode: patch.nbsCode !== undefined ? patch.nbsCode : atual.nbsCode,
      photoId: patch.photoId !== undefined ? patch.photoId : atual.photoId,
    }

    this.registros.set(productId, atualizado)
    return this.semTenant(atualizado)
  }

  async setActive(
    companyId: CompanyId,
    productId: string,
    ativo: boolean,
    _updatedBy: UserId,
  ): Promise<ProductOutput | undefined> {
    const atual = this.registros.get(productId)
    if (atual === undefined || atual.companyId !== companyId || atual.deletedAt !== null) {
      return undefined
    }
    const atualizado = { ...atual, isActive: ativo }
    this.registros.set(productId, atualizado)
    return this.semTenant(atualizado)
  }

  async setDeletedAt(
    companyId: CompanyId,
    productId: string,
    deletedAt: Date | null,
    _updatedBy: UserId,
  ): Promise<boolean> {
    const achado = this.registros.get(productId)
    if (achado === undefined || achado.companyId !== companyId) return false

    this.registros.set(productId, {
      ...achado,
      deletedAt: deletedAt === null ? null : deletedAt.toISOString(),
    })
    return true
  }

  private semTenant(
    registro: ProductOutput & { companyId: CompanyId; deletedAt: string | null },
  ): ProductOutput {
    const { companyId: _omitido, deletedAt: _apagado, ...resto } = registro
    return resto
  }
}

/**
 * Contatos do cliente em memoria — RF-011.
 *
 * Recebe o repositorio de clientes para poder recusar id de outra empresa, que
 * e exatamente o que o adapter de verdade faz antes de inserir: a RLS nao
 * pegaria isso sozinha, porque a linha nova levaria o `company_id` do
 * contexto ainda que o cliente fosse de outra loja.
 */
export class InMemoryCustomerContacts implements CustomerContactRepository {
  private readonly registros: (NewCustomerContact & { id: string; createdAt: string })[] = []
  private sequencia = 0

  constructor(private readonly customers: InMemoryCustomerRepository) {}

  async create(contact: NewCustomerContact): Promise<CustomerContactOutput | undefined> {
    const cliente = await this.customers.findById(contact.companyId, contact.customerId)
    if (cliente === undefined) return undefined

    this.sequencia += 1
    const gravado = {
      ...contact,
      id: `ctt-${this.sequencia}`,
      createdAt: new Date(0).toISOString(),
    }
    this.registros.push(gravado)

    return this.paraSaida(gravado)
  }

  async listByCustomer(
    companyId: string,
    customerId: string,
    limite: number,
  ): Promise<readonly CustomerContactOutput[]> {
    return (
      this.registros
        .filter((c) => c.companyId === companyId && c.customerId === customerId)
        /* Mais recente primeiro, como a ficha mostra — e por `happenedOn`, que e
         o dia do FATO, nao o do registro. */
        .sort((a, b) => b.happenedOn.localeCompare(a.happenedOn))
        .slice(0, limite)
        .map((c) => this.paraSaida(c))
    )
  }

  private paraSaida(
    c: NewCustomerContact & { id: string; createdAt: string },
  ): CustomerContactOutput {
    return {
      id: c.id,
      kind: c.kind,
      description: c.description,
      happenedOn: c.happenedOn,
      createdAt: c.createdAt,
    }
  }
}
