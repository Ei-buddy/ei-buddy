/**
 * NUCLEO — casos de uso.
 *
 * Toda operacao de negocio vive aqui, com transacao, autorizacao e auditoria.
 * Recebe (deps, ExecutionContext, input) e nao sabe se a chamada veio do
 * aplicativo ou do WhatsApp. Tambem e aqui que as PORTAS dos adapters sao
 * declaradas. Ver docs/arquitetura/principios.md#1-core-e-o-nucleo
 *
 * A agenda (NR-034) e o primeiro caso de uso completo e serve de molde para os
 * proximos: porta declarada aqui, repositorio injetado, teste com implementacao
 * em memoria. Cadastros e venda vem com NR-021 e NR-022.
 */
export { AppError, isAppError } from './app-error.js'
export { buildDre } from './accounting/build-dre.js'
export type { BuildDreDeps } from './accounting/build-dre.js'
export { classifyEntry, suggestAccount } from './accounting/classify.js'
export type { Sugestao } from './accounting/classify.js'
export { PLANO_DE_CONTAS_PADRAO } from './accounting/default-chart.js'
export type { ContaPadrao } from './accounting/default-chart.js'
export { createAccount, deleteAccount, renameAccount } from './accounting/manage-accounts.js'
export type { ChartDeps } from './accounting/manage-accounts.js'
export type {
  ChartOfAccountsRepository,
  TotalDaConta,
  NewAccount,
} from './ports/chart-of-accounts.js'
export type { AppErrorCode, FieldIssue } from './app-error.js'

export {
  assertAssinaturaPermiteEscrita,
  assertCanWrite,
  assertPapelPodeEscrever,
  assertSegundoCanal,
  MENSAGEM_ASSINATURA_RESTRITA,
} from './authorization.js'

export type { Channel, CompanyId, ExecutionContext, UseCase, UserId } from './context.js'

/* --- Portas: interfaces que db, worker e os adapters implementam --- */
export type { AppointmentRepository, NewAppointment } from './ports/appointment-repository.js'
export { camposAlterados } from './audit/changed-fields.js'
export type { Alteracao } from './audit/changed-fields.js'
export type { AuditTrail, NewAuditEntry, TransactionalAuditTrail } from './ports/audit-trail.js'
export { adjustStock } from './inventory/adjust-stock.js'
export { inLockOrder } from './inventory/lock-order.js'
export type { AdjustStockDeps } from './inventory/adjust-stock.js'
export { checkStock, checkStockByQuery, estaAbaixoDoMinimo } from './inventory/check-stock.js'
export {
  inicioDaJanela,
  MESES_DA_JANELA,
  suggestRestock,
  sugestaoDeReposicao,
} from './inventory/restock.js'
export type {
  CandidatoAReposicao,
  RestockQueries,
  SuggestRestockDeps,
} from './inventory/restock.js'
export type {
  CheckStockByQueryDeps,
  CheckStockByQueryResult,
  CheckStockDeps,
} from './inventory/check-stock.js'
export type {
  InventoryProductSnapshot,
  InventoryQueries,
  InventoryReader,
  InventoryTransaction,
  InventoryUnitOfWork,
  NewInventoryMovement,
} from './ports/inventory-writers.js'
export type { InvoiceIssuer } from './ports/invoice-issuer.js'
export type {
  CompanyChanges,
  CompanyCoordinates,
  CompanyRepository,
  CustomerRepository,
  NewCompany,
  NewCustomer,
  NewProduct,
  ProductRepository,
} from './ports/registration-repositories.js'
export type { AddressGeocoder, CepAddress, CepLookup } from './ports/cep-lookup.js'
export type { CnpjCompany, CnpjLookup } from './ports/cnpj-lookup.js'
export type { CustomerPatch } from './ports/registration-repositories.js'
export type { ProductPatch } from './ports/registration-repositories.js'
export type { NcmConsulta, NcmLookup } from './ports/ncm-lookup.js'
export type { CustomerContactRepository, NewCustomerContact } from './ports/customer-contacts.js'
export type {
  ConnectionContact,
  ConnectionDirection,
  ConnectionNotifier,
  ConnectionRequests,
  ConnectionRow,
  ConnectionStatus,
  NewConnectionRequest,
  SupplierDirectory,
  SupplierSearchRow,
  SupplierSuggestionRow,
} from './ports/connections.js'
export type {
  CompanySettingsRepository,
  NewReceivable,
  NewSale,
  NewSaleItem,
  NewSalePayment,
  QuoteToSell,
  RegisteredSale,
  RegisteredSaleContent,
  SaleProductReader,
  SaleProductSnapshot,
  SaleSettings,
  SaleTransaction,
  StockMovementOrigin,
  UnitOfWork,
} from './ports/sale-writers.js'
export type { MessageSender } from './ports/message-sender.js'
export {
  ConnectionActionRefusedError,
  ConnectionAlreadyExistsError,
  ConnectionNotFoundError,
  TargetCompanyUnavailableError,
} from './ports/connections.js'
export { searchSuppliers, suggestSuppliers } from './connections/search-suppliers.js'
export type { SearchSuppliersDeps } from './connections/search-suppliers.js'
export {
  connectionPendingCount,
  endConnection,
  listConnections,
  requestConnection,
  respondToConnection,
} from './connections/manage-connections.js'
export type { ManageConnectionsDeps } from './connections/manage-connections.js'
export { resolveCoordinates } from './registration/geocoding.js'
export {
  addCustomerContact,
  type CustomerContactDeps,
  listCustomerContacts,
  TETO_DE_CONTATOS_NA_FICHA,
} from './registration/customer-contacts.js'
export {
  getWhatsappConsent,
  recordWhatsappConsent,
  type WhatsappConsentDeps,
  type WhatsappConsentWriter,
} from './registration/whatsapp-consent.js'
export { lookupAddressByCep, lookupCompanyByCnpj } from './registration/lookups.js'
export type { LookupCepDeps, LookupCnpjDeps } from './registration/lookups.js'
export {
  InMemoryConnectionNotifier,
  InMemoryConnectionRequests,
  InMemorySupplierDirectory,
} from './connections/fakes.js'
export type { PaymentGateway } from './ports/payment-gateway.js'
export type { SubscriptionProvider } from './ports/subscription-provider.js'
export {
  avancar,
  deveAvisarDoFimDoTeste,
  fimDaTolerancia,
  fimDoTeste,
} from './subscriptions/estado.js'
export { avisoDoDia } from './subscriptions/aviso-do-dia.js'
export { hojeDaLoja } from './dia-no-fuso.js'
export type { AvisarLojistaDeps, DesfechoDoAviso } from './subscriptions/avisar-lojista.js'
export type { SubscriptionNotices } from './ports/subscription-notices.js'
export type { LowStockNotices, ProdutoAbaixoDoMinimo } from './ports/low-stock.js'
export { sendLowStockDigest } from './inventory/low-stock-digest.js'
export type { LowStockDigestDeps, LowStockDigestResult } from './inventory/low-stock-digest.js'
export type {
  AssinaturaParaDecidir,
  EventoDaAssinatura,
  PoliticaDeAssinatura,
  Transicao,
} from './subscriptions/estado.js'
export type { SubscriptionRepository } from './ports/subscription-repository.js'
export { startTrial } from './subscriptions/start-trial.js'
export type { StartTrialDeps } from './subscriptions/start-trial.js'
export { getSubscription } from './subscriptions/get-subscription.js'
export type { GetSubscriptionDeps, SubscriptionView } from './subscriptions/get-subscription.js'
export type { CouponRedemption, CouponRepository } from './ports/coupon-repository.js'
export type { WebhookInbox, WebhookInboxSituacao } from './ports/webhook-inbox.js'
export type { PendingReply, PendingReplyStore } from './ports/pending-reply.js'
export type { PeerDirectory, VinculoDoCanal } from './ports/peer-directory.js'
export type {
  Candidato,
  RetrievalStore,
  TipoDeTrecho,
  TrechoParaIndexar,
} from './ports/retrieval.js'
export { normalizarParaBusca } from './agent/normalizar-busca.js'

/* Consumo e custo de cada turno do Buddy, e o teto por loja — NR-408, NR-409. */
export { calculateAiCostUsdMicros, findModelPrice, MODEL_PRICES } from './agent/model-price.js'
export type { ModelPrice } from './agent/model-price.js'
export { recordAiTurn } from './agent/record-ai-turn.js'
export type { RecordAiTurnDeps, RecordAiTurnInput } from './agent/record-ai-turn.js'
export { AI_TURN_OUTCOMES } from './ports/ai-turns.js'
export type {
  AiMonthlyUsage,
  AiTurnOutcome,
  AiTurnRepository,
  AiTurnUsage,
  NewAiTurn,
} from './ports/ai-turns.js'
export { checkAiBudget } from './agent/check-ai-budget.js'
export type { AiBudgetStatus, CheckAiBudgetDeps } from './agent/check-ai-budget.js'

export {
  abrirCanal,
  chavesConsultaTelefoneDoCanal,
  normalizarTelefoneDoCanal,
} from './agent/abrir-canal.js'
export type { AbrirCanalDeps, ResultadoDaBarragem } from './agent/abrir-canal.js'
export type {
  CobrancaRegistrada,
  CustomerChargeRepository,
} from './ports/customer-charge-repository.js'
export {
  checkCoupon,
  previewCoupon,
  previewCouponForCompany,
} from './subscriptions/preview-coupon.js'
export { assinar, faturaEmAberto, situacaoDaFatura } from './subscriptions/assinar.js'
export { cancelarAssinatura } from './subscriptions/cancelar.js'
export type { CancelarDeps } from './subscriptions/cancelar.js'
export { umMesDepois } from './subscriptions/vencimento.js'
export type { AssinarDeps, FaturaDeps } from './subscriptions/assinar.js'
export type { PreviewCouponDeps } from './subscriptions/preview-coupon.js'
export { handleSubscriptionEvent } from './subscriptions/handle-subscription-event.js'
export type {
  HandleSubscriptionEventDeps,
  ResultadoDoEvento,
} from './subscriptions/handle-subscription-event.js'
export { sweepSubscription } from './subscriptions/sweep-subscription.js'
export type {
  ResultadoDaVarredura,
  SweepSubscriptionDeps,
} from './subscriptions/sweep-subscription.js'
export type { ReminderScheduler } from './ports/reminder-scheduler.js'
export type {
  ConfirmationDecision,
  ConfirmationOutcome,
  ConfirmationStore,
  DecidedConfirmation,
  PendingConfirmation,
} from './ports/confirmations.js'
export type {
  ActiveContext,
  AppendTurn,
  ConversationPurgeRepository,
  ConversationRole,
  ConversationStore,
  StoredMessage,
} from './ports/conversations.js'

/* Historico de conversa — NR-062 US5. Relogio = ctx.now; retencao 30 d. */
export { purgeConversationHistory, RETENCAO_MENSAGENS_MS } from './conversations/purge-history.js'
export type {
  PurgeConversationHistoryDeps,
  PurgeConversationHistoryResult,
} from './conversations/purge-history.js'

/* --- Venda — NR-022 --- */
export { createPayable } from './payables/create-payable.js'
export type { CreatePayableDeps } from './payables/create-payable.js'
export { endRecurrence } from './payables/end-recurrence.js'
export { cancelPayable, updatePayable } from './payables/change-payable.js'
export type { ChangePayableDeps } from './payables/change-payable.js'
export { cancelReceivable, updateReceivable } from './receivables/change-receivable.js'
export type { ChangeReceivableDeps } from './receivables/change-receivable.js'
export type { EndRecurrenceDeps, EndRecurrenceResult } from './payables/end-recurrence.js'
export { listPayables } from './payables/list-payables.js'
export type {
  GrupoDeVencimento,
  ListPayablesDeps,
  PayablesAgrupadas,
} from './payables/list-payables.js'
export type {
  IdGenerator,
  NewPayable,
  PayableChanges,
  PayableFilter,
  PayableQueries,
  PayableTransaction,
  PayableUnitOfWork,
} from './ports/payable-repository.js'
export { listReceivables } from './receivables/list-receivables.js'
export { createReceivable } from './receivables/create-receivable.js'
export type { CreateReceivableDeps } from './receivables/create-receivable.js'
export { textoDaCobrancaAoCliente } from './receivables/cobranca-do-cliente.js'
export type { WhatsappConsent, WhatsappConsentReader } from './receivables/cobranca-do-cliente.js'
export { prepareManualCharge, recordManualCharge } from './receivables/manual-charge.js'
export type { ManualChargeDeps } from './receivables/manual-charge.js'
export { sendCustomerCharge } from './receivables/send-customer-charge.js'
export type {
  FailedPaymentLink,
  SendCustomerChargeDeps,
  SendCustomerChargeResult,
} from './receivables/send-customer-charge.js'
export { InMemoryManualReceivables, InMemoryReceivables } from './receivables/fakes.js'
export { InMemoryInvoices } from './fiscal/fakes.js'
export { InMemorySubscriptionRepository } from './subscriptions/fakes.js'
export type {
  GrupoDeRecebimento,
  ListReceivablesDeps,
  ReceivablesAgrupadas,
} from './receivables/list-receivables.js'
export type {
  ChargeLog,
  ManualReceivableTransaction,
  ManualReceivableUnitOfWork,
  NewManualReceivable,
  ReceivableChanges,
  ReceivableForChange,
  ReceivableQueries,
} from './ports/receivable-repository.js'
export { listSettlements } from './settlements/list-settlements.js'
export type { ListSettlementsDeps } from './settlements/list-settlements.js'
export { reverseSettlement } from './settlements/reverse-settlement.js'
export { settlePayable, settleReceivable } from './settlements/settle.js'
export { settledInMonth } from './settlements/settled-in-month.js'
export type { SettlementTotals, TotalQuitado } from './settlements/settled-in-month.js'
export { empresaDaReferencia, referenciaDaCobranca } from './receivables/referencia-da-cobranca.js'
export { ATOR_DO_SISTEMA, usuarioReal } from './system-actor.js'
export { settleCustomerCharge } from './receivables/settle-customer-charge.js'
export type {
  ResultadoDaBaixa,
  SettleCustomerChargeDeps,
} from './receivables/settle-customer-charge.js'
export {
  createBankAccount,
  deleteBankAccount,
  updateBankAccount,
  listBankAccounts,
} from './banking/manage-bank-accounts.js'
export type { BankAccountDeps } from './banking/manage-bank-accounts.js'
export {
  createSupplier,
  deleteSupplier,
  FORNECEDORES_NA_LISTA,
  getSupplier,
  listSuppliers,
  updateSupplier,
} from './suppliers/manage-suppliers.js'
export type { SupplierDeps } from './suppliers/manage-suppliers.js'
export type {
  EnderecoDoFornecedor,
  NewSupplier,
  SupplierPatch,
  SupplierRepository,
} from './ports/supplier-repository.js'
export { InMemorySuppliers } from './suppliers/fakes.js'
export { getBankAccountStatement } from './banking/bank-account-statement.js'
export type { BankAccountStatementDeps } from './banking/bank-account-statement.js'
export type {
  BankAccountRepository,
  MovimentoDaConta,
  NewBankAccount,
} from './ports/bank-account-repository.js'
export { cancelSale } from './sales/cancel-sale.js'
export type { CancelSaleDeps } from './sales/cancel-sale.js'
export { returnSaleItems } from './sales/return-sale-items.js'
export { listDelinquentCustomers } from './receivables/list-delinquents.js'
export type { ListDelinquentsDeps } from './receivables/list-delinquents.js'
export type { DelinquencyQueries } from './ports/delinquency-queries.js'
export type { ReturnSaleItemsDeps } from './sales/return-sale-items.js'
export type {
  LinhaDevolvivel,
  RecebivelDaVenda,
  SaleReturnTransaction,
  SaleReturnUnitOfWork,
  SaleToReturn,
} from './ports/sale-return.js'
export type {
  SaleCancellationTransaction,
  SaleCancellationUnitOfWork,
  SaleToCancel,
} from './ports/sale-cancellation.js'
export type { SettleDeps } from './settlements/settle.js'
export type { SettleResult } from './settlements/settle-once.js'
export { mexeNoSaldoDoCliente } from './settlements/customer-balance.js'
export type {
  NewSettlement,
  SettlementAttempt,
  SettlementQueries,
  SettlementTransaction,
  SettlementUnitOfWork,
  TituloSnapshot,
} from './ports/settlement-writers.js'
export { createDefaultSaleSettings } from './sales/default-settings.js'
export {
  comTaxasDaLoja,
  getPaymentFeeSettings,
  savePaymentFeeSettings,
  tabelaDeTarifas,
  TAXAS_PADRAO,
} from './sales/fee-settings.js'
export type { PaymentFeeSettingsDeps } from './sales/fee-settings.js'
export type {
  PaymentFeeSettingsRepository,
  StoredPaymentFeeSettings,
} from './ports/payment-fee-settings.js'
export { InMemoryPaymentFeeSettings } from './sales/fee-settings-fake.js'
export { registerSale } from './sales/register-sale.js'
export { calculateSaleCharge } from './sales/sale-charge.js'
export type { SaleCharge } from './sales/sale-charge.js'
export { InMemoryUnitOfWork as InMemorySales } from './sales/fakes.js'
export type { RegisterSaleDeps, RegisterSaleResult, StockWarning } from './sales/register-sale.js'

/* --- Cadastros — NR-021 --- */
export { registerCompany } from './registration/register-company.js'
export type { RegisterCompanyDeps } from './registration/register-company.js'
export { getCompany, updateCompany } from './registration/manage-company.js'
export type { ManageCompanyDeps } from './registration/manage-company.js'
export {
  assertIdentifiable,
  checkCustomerWalletByQuery,
  importCustomers,
  registerCustomer,
  searchCustomers,
} from './registration/register-customer.js'
export type {
  CheckCustomerWalletByQueryDeps,
  CheckCustomerWalletByQueryResult,
  RegisterCustomerDeps,
  RegisterCustomerOptions,
  RegisterCustomerResult,
  SearchCustomersDeps,
} from './registration/register-customer.js'
export {
  catalogSummary,
  deleteProduct,
  findProductByBarcode,
  getProduct,
  importProducts,
  generateInternalCode,
  listCatalog,
  productSuggestions,
  registerProduct,
  setProductActive,
  updateProduct,
  registerProductWithStock,
  searchProducts,
  TETO_DO_CATALOGO,
} from './registration/register-product.js'
export type {
  ImportProductsDeps,
  RegisterProductDeps,
  SearchProductsDeps,
} from './registration/register-product.js'
export { resolveCustomerRef, resolveProductRef } from './registration/resolve-ref.js'

/* --- LGPD: exportacao e anonimizacao — NR-031 --- */
export { anonymizeCustomer, NOME_ANONIMIZADO } from './privacy/anonymize-customer.js'
export type { AnonymizeDeps } from './privacy/anonymize-customer.js'
export {
  COLECOES_DA_EXPORTACAO,
  exportCompanyData,
  LINHAS_POR_PAGINA,
} from './privacy/export-company-data.js'
export type { ExportDeps, ExportResult } from './privacy/export-company-data.js'
export type {
  AnonymizationCounts,
  CustomerPersonalData,
  DataSubjectRepository,
  ExportPage,
  ExportSink,
  ExportSource,
} from './ports/privacy.js'

/* --- Importacao de extrato — NR-047 --- */
export { importStatement } from './banking/import-statement.js'
export type { ImportStatementDeps } from './banking/import-statement.js'
export type {
  BankTransactionWriter,
  NewBankTransaction,
  StatementFile,
  StatementParser,
} from './ports/statement-import.js'

/* --- Autenticacao — NR-014 --- */
export { inviteUser } from './auth/invite-user.js'
export { DURACAO_DA_SESSAO_HORAS, login, logout, selectCompany } from './auth/login.js'
export { loadProfile } from './auth/profile.js'
export type { Profile, ProfileDeps } from './auth/profile.js'
/*
 * Implementacoes de desenvolvimento, exportadas como os adapters falsos de
 * fiscal, whatsapp e payments — a ADR-0002 preve AUTH_PROVIDER=fake para
 * desenvolvimento e teste, e producao recusa subir com ele.
 *
 * As tres sao por instancia e nao sobrevivem a reinicio. Isso NAO e detalhe de
 * teste: e o motivo de a guarda de producao existir.
 */
export {
  FakeIdentityProvider,
  InMemoryLoginThrottle,
  InMemoryPlatformAdminAccess,
  InMemorySessionIssuer,
} from './auth/fakes.js'
/* Idem: a trilha so persiste quando `db` expuser repositorio de auditoria. */
export { InMemoryAuditTrail } from './audit/fakes.js'
export { InMemoryConciliacaoComBaixa, InMemoryReconciliation } from './reconciliation/fakes.js'
export { InMemorySettlements } from './settlements/fakes.js'
export { InMemoryChartOfAccounts } from './accounting/fakes.js'
export type { AuthDeps, LoginMeta } from './auth/login.js'
export type {
  IdentityProvider,
  LocalUser,
  LoginThrottle,
  SessionClaims,
  SessionIssuer,
  UserDirectory,
  VerifiedIdentity,
} from './ports/identity.js'

/* --- Trilha de auditoria: leitura — US-061 --- */
export { listAuditActors, listAuditTrail } from './audit/list-audit-trail.js'
export type { ListAuditTrailDeps } from './audit/list-audit-trail.js'
export type { AuditQueries } from './ports/audit-trail.js'
export { InMemoryAuditQueries } from './audit/fakes.js'
/* A trilha de todas as lojas, para o Super Admin — NR-251, DEC-033. */
export { listPlatformAuditActors, listPlatformAuditTrail } from './audit/platform-audit.js'
export type { PlatformAuditDeps } from './audit/platform-audit.js'
export type { PlatformAuditQueries } from './ports/audit-trail.js'

/* --- Super Admin — ADR-0007, RF-131 --- */
export {
  enterCompany,
  exitCompany,
  grantPlatformAdmin,
  revokePlatformAdmin,
  listCompanies as listPlatformCompanies,
  listPlatformAdmins,
  listPlatformUsers,
} from './auth/platform-admin.js'
export type {
  GrantResult as GrantPlatformAdminResult,
  PlatformAdminDeps,
} from './auth/platform-admin.js'
export type { PlatformAdminAccess } from './ports/platform-admin.js'

/* --- Conciliacao bancaria — NR-033 --- */
export {
  createEntryFromTransaction,
  reconcile,
  undoReconciliation,
} from './reconciliation/reconcile.js'
export { JANELA_DE_DIAS, suggestMatches } from './reconciliation/suggest-matches.js'
/* Conciliar da baixa — DEC-026. */
export { autoMatch, confirmReconciliations } from './reconciliation/confirm.js'
export { listBankTransactions } from './reconciliation/list-transactions.js'
export type { ListBankTransactionsDeps } from './reconciliation/list-transactions.js'
export type { ReconciliationDeps, SugestaoDeConciliacao } from './reconciliation/suggest-matches.js'
export type {
  BankTransactionSnapshot,
  LancamentoConciliavel,
  ConciliacaoComBaixaTransaction,
  ConciliacaoComBaixaUnitOfWork,
  NovoLancamentoDeTransacao,
  ReconciliationQueries,
  ReconciliationTransaction,
  ReconciliationUnitOfWork,
} from './ports/reconciliation-repository.js'

/* --- Agenda — NR-034 --- */
export { cancelAppointment } from './schedule/cancel-appointment.js'
export type { CancelAppointmentDeps } from './schedule/cancel-appointment.js'
export { updateAppointment } from './schedule/update-appointment.js'
export type { UpdateAppointmentDeps } from './schedule/update-appointment.js'
export { createAppointment, reminderFireAt } from './schedule/create-appointment.js'
export type { CreateAppointmentDeps } from './schedule/create-appointment.js'
export { listDayAppointments } from './schedule/list-day-appointments.js'
export type { DayAgenda, ListDayAppointmentsDeps } from './schedule/list-day-appointments.js'
export { listAppointmentRange } from './schedule/list-appointment-range.js'
export type { ListAppointmentRangeDeps, RangeAgenda } from './schedule/list-appointment-range.js'

/* Cadastro de conta — NR-014, RF-001, RF-002. */
export { signup } from './auth/signup.js'
export type { SignupDeps } from './auth/signup.js'
/* Cadastro sem repetir e-mail, CNPJ e celular — achado do QA. */
export { checkSignupAvailability } from './auth/signup-availability.js'
export type { SignupAvailabilityDeps } from './auth/signup-availability.js'
export { variantesDoCelular } from './auth/phone-variants.js'
export type { IdentityRegistrar } from './ports/identity.js'
export { requestPasswordReset, resetPassword } from './auth/password-reset.js'
export { changePhone, currentPhone } from './auth/change-phone.js'
export type { ChangePhoneDeps, QuemTroca } from './auth/change-phone.js'
export type {
  IdentityAccountEditor,
  IdentityPhoneChanger,
  UserContacts,
} from './ports/phone-change.js'
export { changeEmail, changeName, changePassword, myAccount } from './auth/my-account.js'
export type { MyAccountDeps } from './auth/my-account.js'
export type { RequestPasswordResetDeps, ResetPasswordDeps } from './auth/password-reset.js'
export type { EmailSender, PasswordResetTokens, PasswordSetter } from './ports/password-reset.js'
export {
  InMemoryCepLookup,
  InMemoryCnpjLookup,
  InMemoryCompanyRepository,
  InMemoryCustomerContacts,
} from './registration/fakes.js'

/* O gatilho da emissao — NR-042, RF-045, RF-046. */
export { requestInvoice } from './fiscal/request-invoice.js'
export {
  invoiceRequestFromSale,
  issueInvoiceJob,
  NOT_SENT,
  resumePendingInvoices,
} from './fiscal/issue-invoice.js'
export type {
  InvoiceJob,
  InvoiceJobOutcome,
  IssueInvoiceDeps,
  ResumedInvoices,
  ResumeInvoicesDeps,
} from './fiscal/issue-invoice.js'
export type { PendingInvoiceDeps } from './fiscal/pending-invoice-reversal.js'
export { JANELA_DO_ENVIO_MS, VEZ_DE_ENVIAR_MS } from './ports/invoice-request.js'
export type {
  InvoiceRequestKey,
  InvoiceRequestStore,
  OpenedInvoiceRequest,
  PendingInvoiceRequest,
  SendingTurn,
} from './ports/invoice-request.js'
export { ESPERA_MAXIMA_DO_PROVEDOR_MS } from './ports/pending-invoice.js'
export type { PendingInvoice } from './ports/pending-invoice.js'
export type { RequestInvoiceDeps } from './fiscal/request-invoice.js'
export type {
  InvoiceQueue,
  ItemFiscalDaVenda,
  SaleFiscalReader,
  VendaParaNota,
  FiscalReadiness,
  SaleInvoiceState,
  SituacaoDaNfce,
} from './ports/sale-fiscal.js'
export { reconcileContingency } from './fiscal/reconcile-contingency.js'
export { cancelSaleInvoice, PRAZO_DE_CANCELAMENTO_MINUTOS } from './fiscal/cancel-invoice.js'
export type { CancelInvoiceDeps } from './fiscal/cancel-invoice.js'
export type {
  ReconcileContingencyDeps,
  ResultadoDaReconciliacao,
} from './fiscal/reconcile-contingency.js'

/* O XML da nota guardado conosco — RNF-037, NR-267. */
export { archiveInvoiceXml, getInvoiceXml } from './fiscal/invoice-xml.js'
export type {
  ArchiveInvoiceXmlDeps,
  GetInvoiceXmlDeps,
  ResultadoDaGuarda,
} from './fiscal/invoice-xml.js'
export type {
  InvoiceXmlArchive,
  InvoiceXmlDownloader,
  TipoDeNota,
  XmlDaVenda,
  XmlPendente,
} from './ports/invoice-xml.js'

/* NFS-e nacional da venda — DEC-031, NR-241. */
export {
  cancelSaleServiceInvoice,
  checkServiceInvoiceJob,
  CONSULTAS_MAXIMAS,
  diaDeCompetencia,
  esperaDaConsulta,
  getSaleServiceInvoice,
  INTERVALO_DA_CONSULTA_NA_TELA_MS,
  issueServiceInvoiceJob,
  montarServico,
  opcaoDoSimples,
  requestServiceInvoice,
} from './fiscal/service-invoice.js'
export type {
  CancelServiceInvoiceDeps,
  GetServiceInvoiceDeps,
  RequestServiceInvoiceDeps,
  ServiceInvoiceJobDeps,
} from './fiscal/service-invoice.js'
export type {
  CityCodeLookup,
  EmpresaParaNfse,
  EstadoDaNfse,
  ItemDaVendaParaNfse,
  NfseGuardada,
  ServiceInvoiceCheck,
  ServiceInvoiceIssuer,
  ServiceInvoiceQueue,
  ServiceInvoiceRepository,
  VendaParaNfse,
} from './ports/service-invoice.js'

/* Relatorios de venda — NR-077, US-041. */
export { buildRevenueByMonth } from './reports/revenue-by-month.js'
export type { RevenueReportDeps } from './reports/revenue-by-month.js'
export { rankCustomers, rankProducts } from './reports/rankings.js'
export type { RankingDeps } from './reports/rankings.js'
export type { MesFaturado, Ranking, ReportRepository } from './ports/report-repository.js'

/* Estoque em memoria — o falso da NR-023, usado por teste de rota e composicao
   de desenvolvimento, como os outros falsos deste pacote. */
export { InMemoryInventory } from './inventory/fakes.js'

/* Historico de vendas — NR-027, US-021. */
export { getSale, listSales } from './sales/list-sales.js'
export type { ListSalesDeps } from './sales/list-sales.js'
export type {
  FiltroDoHistorico,
  ItemDoHistorico,
  PagamentoDoHistorico,
  SaleHistoryRepository,
  VendaDoHistorico,
} from './ports/sale-history.js'
export {
  deleteCustomer,
  getCustomer,
  customerSummary,
  listCustomers,
  restoreCustomer,
  updateCustomer,
} from './registration/register-customer.js'

/* Chamados de suporte — NR-080, US-062. */
/* --- Arquivos: foto do produto e anexo do chamado — NR-285 --- */
export { LIMITE_POR_LOJA_BYTES, openFile, uploadFile } from './files/files.js'
export type { FileContent, FileDeps } from './files/files.js'
export { InMemoryFiles, InMemoryFileStorage } from './files/fakes.js'
export type { FileRepository, FileStorage, NewFile, StoredFile } from './ports/files.js'

export { getTicket, listTickets, openTicket, readTicket, replyToTicket } from './support/tickets.js'
export type { SupportDeps } from './support/tickets.js'
/* Chamados vistos pela plataforma — NR-215. */
export {
  closeSupportTicket,
  openSupportAttachment,
  getSupportInboxTicket,
  listSupportInbox,
  replyAsSupport,
} from './support/platform-inbox.js'
export type { PlatformInboxDeps } from './support/platform-inbox.js'
export type { SupportInbox } from './ports/support-inbox.js'
export type { SupportAlertDirectory, SupportTicketAlert } from './ports/support-alert.js'
export { InMemorySupportInbox } from './support/inbox-fakes.js'
export type { NewTicket, NewTicketMessage, SupportRepository } from './ports/support-repository.js'

/* CRM — NR-109. */
export {
  commentOnCrmCard,
  createCrmCard,
  deleteCrmCard,
  listCrmBoard,
  listTeam,
  moveCrmCard,
} from './crm/crm.js'
export type { CrmDeps, TeamDeps } from './crm/crm.js'
export type { CrmRepository, NewCrmCard, NewCrmComment } from './ports/crm-repository.js'
export type { TeamRepository } from './ports/team-repository.js'
export { InMemoryCrm, InMemoryTeam } from './crm/fakes.js'

/* Custos fixos — NR-110. */
export {
  createFixedCost,
  deleteFixedCost,
  listFixedCosts,
  updateFixedCost,
} from './fixed-costs/manage-fixed-costs.js'
export type { FixedCostDeps } from './fixed-costs/manage-fixed-costs.js'
export { generateFixedCostPayables } from './fixed-costs/generate-payables.js'
export type {
  GenerateFixedCostPayablesDeps,
  GenerateFixedCostPayablesResult,
} from './fixed-costs/generate-payables.js'
export { InMemoryFixedCostGenerator, InMemoryFixedCosts } from './fixed-costs/fakes.js'
export type {
  FixedCostChanges,
  FixedCostPayableDraft,
  FixedCostPayableGenerator,
  FixedCostRepository,
  NewFixedCost,
} from './ports/fixed-cost-repository.js'

/* Custos variaveis — percentual sobre o preco de venda, Topico 6 do TXT. */
export {
  createVariableCost,
  deleteVariableCost,
  updateVariableCost,
  listVariableCosts,
} from './variable-costs/manage-variable-costs.js'
export type { VariableCostDeps } from './variable-costs/manage-variable-costs.js'
export type { NewVariableCost, VariableCostRepository } from './ports/variable-cost-repository.js'

/* Lista de espera do pre-lancamento — NR-111. */
export { submitWaitlistEntry } from './waitlist/submit-waitlist-entry.js'
export type { SubmitWaitlistEntryDeps } from './waitlist/submit-waitlist-entry.js'
export { getWaitlistStats, listWaitlistEntries } from './waitlist/waitlist-admin.js'
export type { WaitlistAdminDeps } from './waitlist/waitlist-admin.js'
export { InMemoryWaitlist } from './waitlist/fakes.js'
export type {
  Contagem,
  NewWaitlistEntry,
  WaitlistFilter,
  WaitlistRepository,
  WaitlistStats,
} from './ports/waitlist-repository.js'

/* Conta de Parceiro e esquema de cupons — NR-115, ADR-0013. */
export {
  approvePartnerApplication,
  listPendingPartnerApplications,
  rejectPartnerApplication,
} from './partners/review-partner-application.js'
export type { ReviewPartnerApplicationDeps } from './partners/review-partner-application.js'
export { resendPartnerApplication } from './partners/resend-partner-application.js'
export type { ResendPartnerApplicationDeps } from './partners/resend-partner-application.js'
export { getMyPartnerApplication } from './partners/my-partner-application.js'
export {
  getMyPartnerCommission,
  listPartnerCommissions,
  recordPartnerPayout,
} from './partners/partner-commission.js'
export type { MyPartnerApplicationDeps } from './partners/my-partner-application.js'
export type {
  PartnerApplicantNotice,
  PartnerApplicationAlert,
  PartnerApplicationRepository,
} from './ports/partner-application-repository.js'
export { InMemoryPartnerApplicationRepository } from './partners/fakes.js'

/* Envio de teste de e-mail pelo Super Admin — achado do QA. */
export { sendTestEmail } from './email/test-email.js'
export { listFailedJobs, resolveFailedJobs } from './platform/failed-jobs.js'
export type { FailedJobsDeps } from './platform/failed-jobs.js'
export type { PlatformQueues } from './ports/platform-queues.js'

/* M1 a M7, funil por loja e custo de IA — spec 014, NR-410. */
export { markTestCompany, readPlatformMetrics } from './platform/platform-metrics.js'
export type { MetricsSettings, PlatformMetricsDeps } from './platform/platform-metrics.js'
export { readUsageDigest } from './platform/usage-digest.js'
export type { UsageDigest, UsageDigestDeps, UsageDigestInput } from './platform/usage-digest.js'

/* O resumo de segunda-feira no canal do time — spec 014, NR-406. */
export { isDigestOverdue, previousWeek } from './platform/digest-week.js'
export type { DigestWeek } from './platform/digest-week.js'
export {
  composeWeeklyDigest,
  sendWeeklyDigest,
  WeeklyDigestNotSentError,
} from './platform/weekly-digest.js'
export type { SendWeeklyDigestDeps, WeeklyDigestContentDeps } from './platform/weekly-digest.js'
export type { DigestOrigin } from './platform/weekly-digest-text.js'
export type {
  Interval,
  NoData,
  TeamMessenger,
  WeekIncidents,
  WeeklyDigestLog,
  WeeklyDigestSources,
  WeekResponseTimes,
} from './ports/weekly-digest.js'
export { isCompanyDataComplete } from './registration/company-data.js'
export type {
  AiTurnFacts,
  CompanyMetricFacts,
  CompanyMetrics,
  MetricPeriod,
  PlatformMetrics,
  ProductFacts,
  SaleFacts,
  SubscriptionStatusChange,
  TestMarkResult,
} from './ports/platform-metrics.js'
export type { EmailTester, TestEmailDeps } from './email/test-email.js'

/* Eventos de uso, e o pedido para nao ser medida — spec 014, NR-412. */
export {
  recordAnonymousUsageEvent,
  recordServerUsageEvent,
  recordUsageEvents,
} from './usage/record-usage-events.js'
export type { UsageEventsDeps } from './usage/record-usage-events.js'
export { createUsageRecorder } from './usage/usage-recorder.js'
export { InMemoryUsage } from './usage/fakes.js'
export { recordInvoiceOutcome } from './fiscal/invoice-usage.js'
export { readUsageMeasurement, setUsageMeasurement } from './usage/usage-measurement.js'
export type { UsageMeasurementDeps } from './usage/usage-measurement.js'
export { noopUsageEventSink } from './ports/usage-events.js'
export type {
  UsageEventSink,
  UsageMeasurement,
  UsageMeasurementChange,
  UsageMeasurementSwitch,
  UsageMoment,
  UsageRecorder,
  UsageSubject,
} from './ports/usage-events.js'

/* Apagar os eventos de uso da loja encerrada — spec 014, FR-037, NR-416. */
export {
  checkUsageEventDeletion,
  deleteUsageEvents,
  listClosedAccounts,
} from './usage/delete-usage-events.js'
export type { UsageEventDeletionDeps } from './usage/delete-usage-events.js'
export { UsageEventStoreError } from './ports/usage-event-deletion.js'
export type {
  ClosedAccountRecord,
  StoredDeletionStatus,
  StoredUsageProfile,
  UsageEventDeletionLog,
  UsageEventDeletionOutcome,
  UsageEventStore,
} from './ports/usage-event-deletion.js'

/* Consentimento dos documentos legais — RF-02, RF-03, LGPD art. 8 §1. */
export { pendingLegalAcceptance, recordLegalAcceptance } from './legal/legal-consent.js'
export type { LegalConsentDeps, OrigemDoAceite } from './legal/legal-consent.js'
export type { LegalConsentRepository } from './ports/legal-consent-repository.js'
export { InMemoryLegalConsentRepository, InMemoryPolicyNoticeViews } from './legal/fakes.js'
/* O aviso de que a politica vai mudar, antes de valer — NR-415. */
export { pendingPolicyChange, recordPolicyChangeSeen } from './legal/policy-change-notice.js'
export type { PolicyChangeNoticeDeps, PolicyChangeViewer } from './legal/policy-change-notice.js'
export type { PolicyNoticeViews } from './ports/policy-notice-views.js'
export {
  addCashMovement,
  cashHistory,
  closeCash,
  currentCash,
  openCash,
} from './cash/cash-register.js'
export type { CashDeps } from './cash/cash-register.js'
export type { CashRegister } from './ports/cash-register.js'
export { InMemoryCashRegister } from './cash/fakes.js'

/* Entrada de mercadoria — NR-158. */
export {
  cancelPurchase,
  custoMedio,
  dividirEmParcelas,
  listPurchases,
  registerPurchase,
} from './purchases/register-purchase.js'
export type { ListPurchasesDeps, RegisterPurchaseDeps } from './purchases/register-purchase.js'
export { InMemoryPurchases } from './purchases/fakes.js'
export type {
  NewPurchase,
  NewPurchaseMovement,
  PurchaseProductSnapshot,
  PurchaseQueries,
  PurchaseTransaction,
  PurchaseUnitOfWork,
} from './ports/purchase-register.js'
/* Orcamento — NR-159. */
export {
  cancelQuote,
  convertQuote,
  createQuote,
  getQuote,
  listQuotes,
  updateQuote,
} from './quotes/quotes.js'
export type { QuoteDeps } from './quotes/quotes.js'
export type {
  FiltroDeOrcamentos,
  NewQuote,
  PaginaDeOrcamentos,
  QuoteChanges,
  QuoteRepository,
} from './ports/quote-repository.js'
export { InMemoryQuotes } from './quotes/fakes.js'
