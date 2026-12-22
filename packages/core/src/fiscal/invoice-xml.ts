import { ErroDeIntegracao } from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import type { ExecutionContext } from '../context.js'
import type {
  InvoiceXmlArchive,
  InvoiceXmlDownloader,
  TipoDeNota,
  XmlPendente,
} from '../ports/invoice-xml.js'

/**
 * Guardar o XML das notas — RNF-037, NR-267.
 *
 * O XML autorizado e o documento fiscal, e a lei manda a LOJA guarda-lo por
 * cinco anos. Ate aqui o banco so tinha o endereco dele no provedor: conta
 * encerrada, arquivo expirado, e a loja ficaria sem documento.
 */

export type ArchiveInvoiceXmlDeps = {
  readonly archive: InvoiceXmlArchive
  readonly downloader: InvoiceXmlDownloader
}

/** Quantos por loja a cada volta. O que sobrar vai na proxima. */
export const XML_POR_VOLTA = 50

export type ResultadoDaGuarda = {
  readonly stored: number
  /** Ainda sem arquivo no provedor: fica para a proxima volta. */
  readonly notReady: number
  readonly failed: number
}

/**
 * O arquivo e mesmo o XML DESTA nota?
 *
 * Uma pagina de erro com status 200, ou o arquivo de outra nota, guardados como
 * se fossem o documento, so seriam descobertos numa fiscalizacao. A chave de
 * acesso aparece dentro do XML da NFC-e, da NFS-e e dos eventos de cancelamento.
 */
export function eOXmlDaNota(xml: string, accessKey: string | null): boolean {
  return xml.trimStart().startsWith('<') && (accessKey === null || xml.includes(accessKey))
}

/** Baixa e guarda um. `false` quando o provedor ainda nao tem o arquivo. */
async function guardar(
  deps: ArchiveInvoiceXmlDeps,
  companyId: string,
  item: XmlPendente,
): Promise<string | undefined> {
  const xml = await deps.downloader.download(companyId, item.path)
  if (xml === undefined) return undefined
  if (!eOXmlDaNota(xml, item.accessKey)) {
    throw new ErroDeIntegracao('O arquivo baixado não é o XML desta nota.', {
      provedor: 'focusnfe',
      operacao: `GET ${item.path}`,
    })
  }
  await deps.archive.store(companyId, item, xml)
  return xml
}

/**
 * Uma volta do job numa loja. Um arquivo que falha nao segura os outros: ele
 * continua pendente e a proxima volta tenta de novo.
 */
export async function archiveInvoiceXml(
  deps: ArchiveInvoiceXmlDeps,
  ctx: ExecutionContext,
): Promise<ResultadoDaGuarda> {
  const pendentes = await deps.archive.listPending(ctx.companyId, XML_POR_VOLTA)
  let stored = 0
  let notReady = 0
  let failed = 0
  for (const item of pendentes) {
    try {
      if ((await guardar(deps, ctx.companyId, item)) === undefined) notReady += 1
      else stored += 1
    } catch {
      failed += 1
    }
  }
  return { stored, notReady, failed }
}

export type GetInvoiceXmlDeps = {
  readonly archive: InvoiceXmlArchive
  /** Ausente quando o servidor nao fala com o provedor. */
  readonly downloader?: InvoiceXmlDownloader
}

/**
 * O XML da nota de uma venda, para o lojista mandar ao contador.
 *
 * Se o job ainda nao passou, baixa na hora e ja guarda: quem acabou de emitir
 * nao espera a proxima volta.
 */
export async function getInvoiceXml(
  deps: GetInvoiceXmlDeps,
  ctx: ExecutionContext,
  input: { readonly saleId: string; readonly kind: TipoDeNota },
): Promise<{ readonly fileName: string; readonly xml: string }> {
  const nota = await deps.archive.findBySale(ctx.companyId, input.saleId, input.kind)
  if (nota === undefined) throw AppError.notFound('Esta venda não tem nota emitida.')

  const fileName = `${input.kind}-${nota.accessKey ?? input.saleId}.xml`
  if (nota.xml !== null) return { fileName, xml: nota.xml }

  const aindaNao = () =>
    AppError.conflict(
      'O XML desta nota ainda não está disponível. Tente de novo em alguns minutos.',
    )
  if (nota.pending === null || deps.downloader === undefined) throw aindaNao()

  try {
    const xml = await guardar(
      { archive: deps.archive, downloader: deps.downloader },
      ctx.companyId,
      nota.pending,
    )
    if (xml === undefined) throw aindaNao()
    return { fileName, xml }
  } catch (erro) {
    if (!(erro instanceof ErroDeIntegracao)) throw erro
    throw aindaNao()
  }
}
