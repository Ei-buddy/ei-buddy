import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * A api PRIVADA do PostHog, de mentira e so para teste: varias lojas, com perfil e
 * eventos, e a exclusao em dois tempos (o perfil some na hora; os eventos, no lote).
 *
 * Imita tambem o que seria perigoso: sem `distinct_id` na pergunta, devolve TODOS os
 * perfis, como a de verdade.
 */

export const FAKE_DELETION_KEY = 'phx_chave0de0mentira0para0teste'
export const FAKE_PROJECT_ID = '4242'

type Profile = { readonly uuid: string; readonly distinctIds: readonly string[] }
type StoredEvent = { readonly profile: string; readonly name: string }
type Deletion = { readonly person_uuid: string; status: 'pending' | 'completed' }
type Answer = { readonly status: number; readonly body: unknown }

async function jsonOf(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const raw = Buffer.concat(chunks).toString('utf8')
  return raw === '' ? {} : (JSON.parse(raw) as Record<string, unknown>)
}

export async function startFakePrivateApi() {
  let profiles: Profile[] = []
  let events: StoredEvent[] = []
  const deletions: Deletion[] = []
  const requests: string[] = []
  let override: (Answer | 'hang' | 'redirect') | undefined

  const results = (rows: unknown[]): Answer => ({ status: 200, body: { results: rows } })

  function bulkDelete(body: Record<string, unknown>): Answer {
    const wanted = body.distinct_ids
    if (!Array.isArray(wanted) || wanted.length === 0) {
      return { status: 400, body: { detail: 'You need to specify either distinct_ids or ids' } }
    }
    const found = profiles.filter((p) => p.distinctIds.some((id) => wanted.includes(id)))
    profiles = profiles.filter((p) => !found.includes(p))
    if (body.delete_events === true) {
      deletions.push(...found.map((p) => ({ person_uuid: p.uuid, status: 'pending' as const })))
    }
    return {
      status: 202,
      body: {
        persons_found: found.length,
        persons_deleted: 0,
        persons_queued_for_deletion: found.length,
        events_queued_for_deletion: body.delete_events === true && found.length > 0,
        deletion_errors: [],
      },
    }
  }

  function answer(method: string, url: URL, body: Record<string, unknown>): Answer {
    const query = url.searchParams
    switch (`${method} ${url.pathname}`) {
      case `GET /api/projects/${FAKE_PROJECT_ID}/persons/`: {
        const wanted = query.get('distinct_id')
        return results(
          profiles
            .filter((p) => !wanted || p.distinctIds.includes(wanted))
            .map((p) => ({ uuid: p.uuid, distinct_ids: p.distinctIds, properties: {} })),
        )
      }
      case `POST /api/projects/${FAKE_PROJECT_ID}/persons/bulk_delete/`:
        return bulkDelete(body)
      case `GET /api/projects/${FAKE_PROJECT_ID}/persons/deletion_status/`: {
        const wanted = query.get('person_uuid')
        return results(deletions.filter((d) => !wanted || d.person_uuid === wanted))
      }
      default:
        return { status: 404, body: { detail: 'Not found.' } }
    }
  }

  const server = createServer((request, response) => {
    void jsonOf(request).then((body) => {
      requests.push(`${request.method} ${request.url} ${JSON.stringify(body)}`)
      if (override === 'hang') return
      if (override === 'redirect') {
        response.writeHead(302, { location: 'http://127.0.0.1:1/' }).end()
        return
      }
      const isAllowed = request.headers.authorization === `Bearer ${FAKE_DELETION_KEY}`
      const { status, body: sent } =
        override ??
        (isAllowed
          ? answer(request.method ?? '', new URL(request.url ?? '', 'http://localhost'), body)
          : { status: 401, body: { detail: 'Invalid personal API key.' } })
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(sent))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  return {
    host: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    /** Um perfil que responde por estes identificadores, com tantos eventos. */
    store(distinctIds: readonly string[], eventCount: number): void {
      const uuid = randomUUID()
      profiles.push({ uuid, distinctIds })
      events.push(...Array.from({ length: eventCount }, () => ({ profile: uuid, name: 'sale' })))
    },
    /** O lote do fim de semana: so agora os eventos somem. */
    runWeekendBatch(): void {
      const pending = deletions.filter((d) => d.status === 'pending')
      events = events.filter((e) => !pending.some((d) => d.person_uuid === e.profile))
      for (const deletion of pending) deletion.status = 'completed'
    },
    eventCount: () => events.length,
    /** Quantos perfis respondem por este identificador. */
    profilesOf: (distinctId: string) =>
      profiles.filter((p) => p.distinctIds.includes(distinctId)).length,
    /** Responder sempre isto; sem argumento, volta ao normal. */
    answerWith(next?: Answer | 'hang' | 'redirect'): void {
      override = next
    },
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

export type FakePrivateApi = Awaited<ReturnType<typeof startFakePrivateApi>>
