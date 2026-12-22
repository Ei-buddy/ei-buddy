import { createReadStream } from 'node:fs'
import { type FileHandle, mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { type ExportCollection, type ExportManifest, NOME_DA_COLECAO } from '@na-regua/contracts'
import { COLECOES_DA_EXPORTACAO, type ExportSink } from '@na-regua/core'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'

/**
 * O pacote da exportacao, em `.zip` — NR-284, RF-125, LGPD art. 18.
 *
 * ## Baixa na hora, e nao fica guardado
 *
 * Ate a NR-284 o pacote era uma pasta no disco do servidor, e quem exportava
 * recebia o CAMINHO dela: para ter o arquivo era preciso pedir ao Suporte. A
 * base inteira da loja, com nome e telefone de cliente, ficava em claro numa
 * maquina de producao ate alguem lembrar de apagar.
 *
 * Agora o arquivo existe so enquanto a resposta e enviada. Nao ha o que
 * guardar, e por isso a exportacao nao depende do armazenamento da DEC-030.
 *
 * ## Arquivo temporario, e nao fluxo direto para a resposta
 *
 * Escrever direto no corpo dispensaria o disco, e deixaria sem saida o erro no
 * meio: o `200` ja teria ido, e a pessoa ficaria com um pacote cortado. Gerando
 * antes, a falha vira uma mensagem de erro de verdade, e o manifesto cabe no
 * cabecalho.
 *
 * ## JSONL, uma linha por registro
 *
 * Nao JSON: um arquivo com um array gigante obriga quem le a carrega-lo inteiro
 * na memoria, que e o problema que a paginacao do caso de uso existe para
 * evitar.
 *
 * Nao CSV: metade das colunas e `jsonb` ou nula, e CSV nao distingue nulo de
 * string vazia. Num pacote de portabilidade essa diferenca e a diferenca entre
 * "o cliente nao informou telefone" e "o telefone e uma string vazia".
 */
export type PacoteDeExportacao = ExportSink & {
  /** O arquivo pronto. Ao terminar a leitura — ou desistir dela — ele e apagado. */
  abrir(): Promise<{ readonly fluxo: Readable; readonly tamanho: number }>
  /** Apaga o que foi escrito. Para a exportacao que falhou no meio. */
  descartar(): Promise<void>
}

const codificador = new TextEncoder()

export function criarPacoteDeExportacao(carimbo: Date): PacoteDeExportacao {
  return new PacoteZip(carimbo)
}

class PacoteZip implements PacoteDeExportacao {
  private pasta: string | undefined
  private arquivo: FileHandle | undefined
  /** O que o `Zip` produziu e ainda nao foi para o disco. */
  private pendente: Uint8Array[] = []
  private falha: Error | undefined
  private aberta: { readonly colecao: ExportCollection; readonly entrada: ZipDeflate } | undefined
  private readonly escritas = new Set<ExportCollection>()

  private readonly zip = new Zip((erro, pedaco) => {
    if (erro !== null) this.falha = erro
    else this.pendente.push(pedaco)
  })

  constructor(private readonly carimbo: Date) {}

  async writeRows(
    collection: ExportCollection,
    rows: readonly Record<string, unknown>[],
  ): Promise<void> {
    if (this.aberta?.colecao !== collection) this.comecar(collection)

    const bloco = rows.map((linha) => JSON.stringify(linha)).join('\n') + '\n'
    this.aberta!.entrada.push(codificador.encode(bloco), false)
    await this.gravar()
  }

  async writeFile(name: string, bytes: Uint8Array): Promise<void> {
    this.terminarColecao()
    /* Sem comprimir: foto e PDF ja vem comprimidos. */
    const entrada = new ZipPassThrough(name)
    entrada.mtime = this.carimbo
    this.zip.add(entrada)
    entrada.push(bytes, true)
    await this.gravar()
  }

  async finish(manifest: unknown): Promise<void> {
    /* O manifesto cita um arquivo por colecao. A que nao tem registro entra
       vazia: procurar o arquivo citado e nao achar parece pacote incompleto. */
    for (const colecao of COLECOES_DA_EXPORTACAO) {
      if (!this.escritas.has(colecao)) this.comecar(colecao)
    }
    this.terminarColecao()

    this.inteiro('LEIA-ME.txt', leiaMe(manifest as ExportManifest))
    /* O manifesto e o ULTIMO: um pacote sem ele e reconhecivelmente incompleto. */
    this.inteiro('manifest.json', JSON.stringify(manifest, null, 2))

    this.zip.end()
    await this.gravar()
    await this.arquivo?.close()
    this.arquivo = undefined
  }

  async abrir(): Promise<{ fluxo: Readable; tamanho: number }> {
    const caminho = this.caminho()
    const leitura = await open(caminho, 'r')
    const { size } = await leitura.stat()
    await leitura.close()

    const fluxo = createReadStream(caminho)
    /* `close` vem tanto no fim quanto na conexao que caiu no meio. */
    fluxo.once('close', () => void this.descartar())
    return { fluxo, tamanho: size }
  }

  async descartar(): Promise<void> {
    await this.arquivo?.close().catch(() => undefined)
    this.arquivo = undefined
    if (this.pasta !== undefined) await rm(this.pasta, { recursive: true, force: true })
  }

  private comecar(colecao: ExportCollection): void {
    if (this.escritas.has(colecao)) {
      throw new Error(`A colecao ${colecao} ja foi fechada no pacote.`)
    }
    this.terminarColecao()
    const entrada = this.entrada(`${colecao}.jsonl`)
    this.escritas.add(colecao)
    this.aberta = { colecao, entrada }
  }

  private terminarColecao(): void {
    this.aberta?.entrada.push(new Uint8Array(0), true)
    this.aberta = undefined
  }

  private inteiro(nome: string, texto: string): void {
    this.entrada(nome).push(codificador.encode(texto), true)
  }

  private entrada(nome: string): ZipDeflate {
    const entrada = new ZipDeflate(nome, { level: 6 })
    entrada.mtime = this.carimbo
    this.zip.add(entrada)
    return entrada
  }

  private caminho(): string {
    if (this.pasta === undefined) throw new Error('O pacote ainda nao foi escrito.')
    return join(this.pasta, 'pacote.zip')
  }

  private async gravar(): Promise<void> {
    if (this.falha !== undefined) throw this.falha

    if (this.arquivo === undefined) {
      /* `mkdtemp` cria a pasta so para o dono do processo: e a base inteira de
         uma loja que passa por aqui. */
      this.pasta = await mkdtemp(join(tmpdir(), 'eibuddy-exportacao-'))
      this.arquivo = await open(this.caminho(), 'w', 0o600)
    }

    const pedacos = this.pendente
    this.pendente = []
    for (const pedaco of pedacos) await this.arquivo.write(pedaco)
  }
}

function leiaMe(manifest: ExportManifest): string {
  const largura = Math.max(...manifest.collections.map((c) => c.file.length))
  const linhas = manifest.collections.map(
    (c) => `  ${c.file.padEnd(largura)}  ${NOME_DA_COLECAO[c.name]}: ${c.rows}`,
  )

  return [
    'EiBuddy: exportação completa dos dados da empresa',
    '',
    `Gerada em ${manifest.generatedAt} (horário UTC).`,
    '',
    'Cada arquivo .jsonl é um tipo de registro, com um registro por linha, em',
    'formato JSON. Valores em dinheiro estão em centavos (1990 é R$ 19,90) e as',
    'datas com hora estão em UTC. Um sistema que importa dados lê este formato',
    'direto; para abrir em planilha, use os botões de exportar de cada tela.',
    '',
    'Arquivo e quantidade de registros:',
    '',
    ...linhas,
    '',
    ...linhasDosArquivos(manifest),
    'O arquivo manifest.json traz a mesma lista para conferência automática.',
    'Este pacote tem dados pessoais de clientes: guarde em lugar seguro.',
    '',
  ].join('\r\n')
}

function linhasDosArquivos({ files }: ExportManifest): string[] {
  if (files.exported === 0 && files.missing.length === 0) return []
  const linhas = [`As fotos e os anexos estão na pasta arquivos (${files.exported}).`]
  if (files.missing.length > 0) {
    linhas.push(`Não encontrados no servidor: ${files.missing.join(', ')}.`)
  }
  return [...linhas, '']
}
