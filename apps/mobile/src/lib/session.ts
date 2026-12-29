import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import { identifySession } from './error-capture'

/**
 * Sessao do usuario no aplicativo — NR-070.
 *
 * Diferente do web, que passa por Route Handlers do Next para o token nunca
 * chegar ao JavaScript da pagina, aqui o app fala direto com a api. Nao ha
 * servidor no meio e nao ha XSS — o que ha e um aparelho que pode ser perdido,
 * emprestado ou ter backup extraido.
 *
 * ## Por que o token NAO fica no AsyncStorage
 *
 * O AsyncStorage e texto puro no sistema de arquivos do app. Em aparelho com
 * root, e em backups nao criptografados, ele e legivel. Guardar ali um token
 * que abre doze horas de sessao seria deixar a chave debaixo do tapete.
 *
 * O `expo-secure-store` usa Keychain no iOS e Keystore no Android — o mesmo
 * lugar onde o sistema guarda senha. O comentario que existia neste arquivo ja
 * dizia isso ("trocar antes de sair do prototipo"); agora que ha token de
 * verdade, trocou.
 *
 * O que NAO e segredo — nome, empresa ativa — continua no AsyncStorage: ele e
 * mais rapido, aceita objeto grande, e nao ha nada a proteger ali.
 */

const CHAVE_PERFIL = 'eibuddy:perfil'

/**
 * Ponto, e nao dois-pontos: o SecureStore so aceita letras, numeros, `.`, `-` e
 * `_`, e LANCA com qualquer outra coisa. Com `eibuddy:token` o token nunca foi
 * guardado em aparelho nenhum, e a excecao era engolida logo abaixo — NR-281. O
 * AsyncStorage, das outras chaves, aceita os dois-pontos.
 */
const CHAVE_TOKEN = 'eibuddy.token'

/**
 * O token desta execucao do app.
 *
 * Aparelho sem armazenamento seguro ainda funciona ate fechar, em vez de
 * responder 401 em toda tela logo depois de entrar. Nunca vai para disco: ao
 * abrir de novo, sem o SecureStore, a pessoa entra outra vez.
 */
let tokenDaExecucao: string | null = null

/** Uma loja a que a pessoa tem acesso. */
export type LojaDaSessao = {
  readonly companyId: string
  readonly companyName: string
  readonly role: string
}

/**
 * O que a interface precisa mostrar sobre quem entrou.
 *
 * `empresaId` e `lojas` entraram junto com a escolha de loja. Antes a sessao
 * guardava so o NOME da empresa ativa, e com isso:
 *
 * - o menu nao tinha como dizer em qual loja a pessoa esta — e nao dizia;
 * - trocar de loja era impossivel sem sair e entrar de novo, porque a lista de
 *   vinculos se perdia depois do login.
 */
export type Sessao = {
  userId: string
  nome: string
  empresa: string
  /**
   * Nulo enquanto a pessoa nao escolheu, e isso e estado LEGITIMO.
   *
   * Acontece entre o login e a escolha, e sobrevive a fechar o app no meio: a
   * porta de entrada manda quem esta assim de volta para escolher, em vez de
   * abrir o painel sem empresa e falhar em toda chamada.
   */
  empresaId: string | null
  readonly lojas: readonly LojaDaSessao[]
  /**
   * Super Admin da plataforma — ADR-0007. Opcional porque sessoes gravadas
   * antes deste campo nao o tem, e ausente vale como nao-admin.
   */
  readonly admin?: boolean
}

let donoDaSessao: string | undefined

/**
 * Quem esta dentro e em que loja, so pelos numeros internos. `undefined` = ninguem.
 * O evento de uso de uma sessao nao pode sair com o token de outra — NR-414.
 */
export const sessionOwner = (): string | undefined => donoDaSessao

/** O erro de tela leva os ids de quem esta dentro, e nunca o nome — NR-403. */
const identificar = ({ userId, empresaId }: Pick<Sessao, 'userId' | 'empresaId'>) => {
  donoDaSessao = `${userId}:${empresaId ?? ''}`
  identifySession({ userId, companyId: empresaId ?? undefined })
}

const esquecer = () => {
  donoDaSessao = undefined
  identifySession({})
}

export async function abrirSessao(sessao: Sessao, token: string): Promise<void> {
  identificar(sessao)
  await Promise.all([
    AsyncStorage.setItem(CHAVE_PERFIL, JSON.stringify(sessao)).catch(() => undefined),
    guardarToken(token),
  ])
}

/**
 * Troca a empresa ativa sem mexer no token — o Super Admin entrando numa loja
 * (ou saindo dela) muda o estado da sessao no servidor, e o mesmo token segue.
 */
export async function atualizarEmpresaAtiva(
  empresaId: string | null,
  empresa: string,
): Promise<void> {
  const atual = await lerSessao()
  if (atual === null) return
  identificar({ ...atual, empresaId })
  await AsyncStorage.setItem(CHAVE_PERFIL, JSON.stringify({ ...atual, empresaId, empresa })).catch(
    () => undefined,
  )
}

export async function lerSessao(): Promise<Sessao | null> {
  try {
    const bruto = await AsyncStorage.getItem(CHAVE_PERFIL)
    if (!bruto) {
      esquecer()
      return null
    }
    const sessao = JSON.parse(bruto) as Sessao
    identificar(sessao)
    return sessao
  } catch {
    return null
  }
}

export async function encerrarSessao(): Promise<void> {
  esquecer()
  tokenDaExecucao = null
  await Promise.all([
    AsyncStorage.removeItem(CHAVE_PERFIL).catch(() => undefined),
    /*
     * Apagar o TOKEN e o que de fato encerra. Se so o perfil saisse, a tela
     * mostraria "entre na sua conta" com um token valido ainda guardado — e a
     * proxima chamada continuaria autenticada.
     */
    SecureStore.deleteItemAsync(CHAVE_TOKEN).catch(() => undefined),
  ])
}

/** Quem leva a pessoa ao login quando a sessao vence: o layout do app. */
let aoExpirar: (() => void) | null = null

export function quandoExpirar(fazer: () => void): () => void {
  aoExpirar = fazer
  return () => {
    if (aoExpirar === fazer) aoExpirar = null
  }
}

/**
 * O servidor recusou este token — NR-281.
 *
 * A sessao dura doze horas. Vencida, o app mostrava "entre na sua conta" dentro
 * de cada tela, sem levar a pessoa ao login. Recebe o token USADO porque varias
 * telas perguntam ao mesmo tempo: a primeira recusa encerra, e as outras (ou uma
 * resposta atrasada de antes do novo login) nao derrubam a sessao nova.
 */
export async function expirarSessao(tokenUsado: string): Promise<void> {
  if (tokenDaExecucao !== tokenUsado) return
  await encerrarSessao()
  aoExpirar?.()
}

async function guardarToken(token: string): Promise<void> {
  tokenDaExecucao = token
  try {
    await SecureStore.setItemAsync(CHAVE_TOKEN, token, {
      /*
       * So depois do primeiro desbloqueio, e nunca em backup. Sem isto, o token
       * viajaria no backup do aparelho para outro dispositivo — e uma sessao
       * restaurada de backup e uma sessao que ninguem abriu.
       */
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    })
  } catch {
    /*
     * Aparelho sem armazenamento seguro disponivel. NAO cai para o
     * AsyncStorage: silenciosamente guardar em texto puro seria pior que
     * falhar, porque ninguem descobriria. A sessao vale ate o app fechar
     * (`tokenDaExecucao`), e o aviso fica no console de quem desenvolve.
     */
    if (__DEV__) console.warn('O token nao foi para o armazenamento seguro.')
  }
}

export async function lerToken(): Promise<string | null> {
  if (tokenDaExecucao !== null) return tokenDaExecucao
  try {
    tokenDaExecucao = await SecureStore.getItemAsync(CHAVE_TOKEN)
    return tokenDaExecucao
  } catch {
    return null
  }
}
