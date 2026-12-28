import type { UsageMeasurementSetting } from '@na-regua/contracts'
import { AppError } from '../app-error.js'
import type { CompanyId, UserId } from '../context.js'
import type { PlatformAdminAccess } from '../ports/platform-admin.js'
import type { UsageMeasurementSwitch } from '../ports/usage-events.js'

export type UsageMeasurementDeps = {
  readonly platformAdmin: Pick<PlatformAdminAccess, 'isPlatformAdmin'>
  readonly usageMeasurementSwitch: UsageMeasurementSwitch
}

async function assertPlatformAdmin(deps: UsageMeasurementDeps, userId: UserId): Promise<void> {
  if (!(await deps.platformAdmin.isPlatformAdmin(userId))) {
    throw AppError.forbidden('Somente Super Admin muda a medição de uso de uma loja.')
  }
}

const companyNotFound = () => AppError.notFound('Empresa não encontrada.')

export async function readUsageMeasurement(
  deps: UsageMeasurementDeps,
  requestedBy: UserId,
  companyId: CompanyId,
): Promise<UsageMeasurementSetting> {
  await assertPlatformAdmin(deps, requestedBy)
  const isMeasured = await deps.usageMeasurementSwitch.read(requestedBy, companyId)
  if (isMeasured === undefined) throw companyNotFound()
  return { isMeasured }
}

/**
 * Atende o pedido para nao ser medida, que chega pelo Suporte — FR-032, e a
 * promessa da Politica de Privacidade. Vale para a loja inteira e na hora.
 *
 * Repetir o mesmo pedido e sucesso e nao cria segundo registro na trilha.
 */
export async function setUsageMeasurement(
  deps: UsageMeasurementDeps,
  requestedBy: UserId,
  companyId: CompanyId,
  isMeasured: boolean,
): Promise<void> {
  await assertPlatformAdmin(deps, requestedBy)
  const result = await deps.usageMeasurementSwitch.set(requestedBy, companyId, isMeasured)
  if (result === 'not_found') throw companyNotFound()
}
