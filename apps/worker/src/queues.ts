/**
 * Filas do sistema.
 *
 * Nomenclatura: `<dominio>-<acao>` em kebab-case (docs/produto/glossario.md).
 * NAO usar `:` — o BullMQ o reserva como separador de chave no Redis e recusa
 * o nome em tempo de execucao.
 * Toda fila precisa de fila de descarte visivel e reprocessavel — RNF-062.
 */
export const QUEUES = {
  /** Emissao fiscal assincrona. Nao pode bloquear o fechamento da venda — RNF-004. */
  invoiceIssue: 'invoice-issue',
  /** Retoma a NFC-e pedida que ficou sem resposta — TRI-039. */
  invoiceResume: 'invoice-resume',
  /** Envio de mensagem pelo WhatsApp: cobranca, comprovante, catalogo. */
  whatsappSend: 'whatsapp-send',
  /** Varredura diaria de recebiveis vencidos — docs/arquitetura/fluxos.md */
  chargeOverdue: 'charge-overdue',
  /** Expurgo de corpos de conversa com mais de 30 dias — RNF-035, NR-062 US5. */
  conversationPurge: 'conversation-purge',
  /**
   * Varredura diaria das assinaturas — RF-111, RF-117, NR-063.
   *
   * O agendamento precisa cair entre 03h e 21h de Brasilia: o prazo do lojista
   * e um DIA de calendario, e o job compara em UTC. Fora dessa janela o UTC ja
   * virou, e a loja seria restringida um dia antes do combinado.
   */
  subscriptionSweep: 'subscription-sweep',
  /** Resumo diario dos produtos abaixo do minimo — RF-026, NR-272. */
  lowStockDigest: 'low-stock-digest',
  /** Importacao periodica de extrato bancario. */
  bankSync: 'bank-sync',
  /** NFS-e nacional: envia o pedido da venda — DEC-031, NR-241. */
  serviceInvoiceIssue: 'service-invoice-issue',
  /** NFS-e nacional: consulta de novo a nota que segue processando — NR-241. */
  serviceInvoiceCheck: 'service-invoice-check',
  /** Baixa e guarda o XML das notas autorizadas — RNF-037, NR-267. */
  invoiceXmlArchive: 'invoice-xml-archive',
  /** Processamento de webhook recebido, apos resposta 200 imediata. */
  webhookProcess: 'webhook-process',
  /** Resumo da semana no Discord do time, segunda as 8h — FR-012, NR-406. */
  weeklyDigest: 'weekly-digest',
} as const

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES]

/** Politica padrao: espera crescente e limite de tentativas — RNF-011, RF-130. */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: { age: 24 * 3600, count: 1_000 },
  removeOnFail: false,
} as const
