import { randomInt } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { PeerDirectory } from '@na-regua/agent'
import type { ChatShop, ShopDirectory } from '@na-regua/whatsapp/fake-meta/chat'
import type { FastifyInstance } from 'fastify'

/**
 * As lojas de teste do chat local — NR-420.
 *
 * Cada loja nasce pelo cadastro de verdade, e nada que já existia é tocado. O
 * arquivo guarda só as que o chat criou: procurar as outras no banco pediria um
 * papel que ignora a RLS. Loja que a pessoa já tem, ela acha digitando o celular.
 */

type SavedShop = { readonly phone: string; readonly email: string }

/** Vale só no banco local, e a tela a mostra para abrir a loja no site. */
const TEST_SECRET = 'senha-de-teste'

const PRODUCTS = [
  { description: 'café em grãos', costPriceCents: 1_000, salePriceCents: 2_500, stock: 7 },
  { description: 'pão de queijo', costPriceCents: 200, salePriceCents: 600, stock: 30 },
]

export function createTestShops(deps: {
  /** Uma api com cadastro e produtos, chamada em memória. */
  readonly api: FastifyInstance
  readonly peers: PeerDirectory
  readonly file: string
}): ShopDirectory {
  const { api, peers, file } = deps

  async function find(phone: string): Promise<ChatShop | undefined> {
    const peer = await peers.resolve(phone)
    if (peer === null) return undefined
    return {
      phone,
      name: peer.companyName ?? 'sem nome',
      ...(peer.userName === undefined ? {} : { ownerName: peer.userName }),
    }
  }

  return {
    find,

    list: async () => {
      const found = await Promise.all(
        (await readSaved(file)).map(async ({ phone, email }) => {
          const shop = await find(phone)
          return shop && { ...shop, login: { email, secret: TEST_SECRET } }
        }),
      )
      /* O banco pode ter sido apagado, ou ser outro, desde que ela nasceu. */
      return found.filter((shop) => shop !== undefined)
    },

    create: async () => {
      const cnpj = syntheticCnpj()
      const number = String(randomInt(1_000, 9_999))
      const localPhone = `419${randomInt(10_000_000, 99_999_999)}`
      const email = `dona-do-chat@${cnpj}.local`
      const name = `Loja de Teste ${number}`

      const signup = await api.inject({
        method: 'POST',
        url: '/auth/signup',
        payload: {
          name: 'Dona de Teste',
          email,
          phone: localPhone,
          secret: TEST_SECRET,
          legalName: name,
          cnpj,
          acceptedLegalTerms: true,
        },
      })
      if (signup.statusCode !== 201) {
        throw new Error(`O cadastro da loja de teste respondeu ${signup.statusCode}.`)
      }

      const { token } = signup.json<{ token: string }>()
      for (const product of PRODUCTS) {
        await api.inject({
          method: 'POST',
          url: '/produtos',
          headers: { authorization: `Bearer ${token}` },
          payload: { ...product, unitOfMeasure: 'un', minStock: 0 },
        })
      }

      const phone = `55${localPhone}`
      await save(file, [...(await readSaved(file)), { phone, email }])
      return {
        phone,
        name,
        ownerName: 'Dona de Teste',
        login: { email, secret: TEST_SECRET },
      }
    },
  }
}

async function readSaved(file: string): Promise<readonly SavedShop[]> {
  try {
    const saved: unknown = JSON.parse(await readFile(file, 'utf8'))
    return Array.isArray(saved) ? (saved as unknown[]).filter(isSavedShop) : []
  } catch {
    /* Ainda não existe, ou alguém o estragou: a lista recomeça vazia. */
    return []
  }
}

function isSavedShop(value: unknown): value is SavedShop {
  const { phone, email } = (value ?? {}) as Partial<SavedShop>
  return typeof phone === 'string' && typeof email === 'string'
}

async function save(file: string, shops: readonly SavedShop[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(shops, null, 2)}\n`)
}

/** Dígitos verificadores certos, e a raiz sorteada. */
function syntheticCnpj(): string {
  const base = `${String(Date.now()).slice(-8)}${randomInt(1_000, 9_999)}`
  const withDigit = (digits: string): string => {
    const sum = [...digits].reduce((total, digit, index) => {
      const weight = ((digits.length - index - 1) % 8) + 2
      return total + Number(digit) * weight
    }, 0)
    return `${digits}${sum % 11 < 2 ? 0 : 11 - (sum % 11)}`
  }
  return withDigit(withDigit(base))
}
