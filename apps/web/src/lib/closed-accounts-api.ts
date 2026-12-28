import type { ClosedAccount, ClosedAccountsOutput } from '@na-regua/contracts'
import { pedir, type Resultado } from './http'

/** As contas encerradas e os eventos de uso delas — NR-416, spec 014 (FR-037). */

export const loadClosedAccounts = (): Promise<Resultado<ClosedAccountsOutput>> =>
  pedir('/api/admin/contas-encerradas')

const eventsPath = (companyId: string) =>
  `/api/admin/empresas/${encodeURIComponent(companyId)}/eventos-de-uso`

export const deleteUsageEvents = (companyId: string): Promise<Resultado<ClosedAccount>> =>
  pedir(eventsPath(companyId), { method: 'DELETE' })

export const checkUsageEventDeletion = (companyId: string): Promise<Resultado<ClosedAccount>> =>
  pedir(`${eventsPath(companyId)}/conferencia`, { method: 'POST' })
