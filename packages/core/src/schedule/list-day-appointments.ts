import type { AppointmentOutput, ListDayAppointmentsInput } from '@na-regua/contracts'
import type { ExecutionContext } from '../context.js'
import { intervaloDeDias } from '../dia-no-fuso.js'
import type { AppointmentRepository } from '../ports/appointment-repository.js'

export type ListDayAppointmentsDeps = {
  readonly appointments: AppointmentRepository
}

export type DayAgenda = {
  readonly day: string
  readonly appointments: readonly AppointmentOutput[]
  /**
   * Confirmacao explicita de agenda livre — RF-093.
   *
   * Existe como campo, e nao como lista vazia, porque "nao ha nada hoje" e
   * "nao consegui carregar" sao coisas diferentes e a tela precisa distinguir.
   * Lista vazia sozinha nao diz qual das duas aconteceu.
   */
  readonly isEmpty: boolean
}

/**
 * Compromissos do dia, em ordem de horario — RF-093.
 *
 * Leitura: nao passa por `assertCanWrite`. `accountant` e somente leitura,
 * entao pode ver a agenda.
 */
export async function listDayAppointments(
  deps: ListDayAppointmentsDeps,
  ctx: ExecutionContext,
  input: ListDayAppointmentsInput,
): Promise<DayAgenda> {
  /* O dia e o da loja, e nao o de UTC: um compromisso das 22h de Brasilia ja e
     o dia seguinte em Londres, e sumiria da agenda de hoje — NR-438. */
  const { from, to } = intervaloDeDias(input.day, input.day)

  const appointments = await deps.appointments.listBetween(ctx.companyId, from, to)

  return {
    day: input.day,
    appointments,
    isEmpty: appointments.length === 0,
  }
}
