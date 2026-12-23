import { encaminhar } from '@/lib/bff'

/** As lojas encerradas e a exclusao dos eventos de uso de cada uma — NR-416. */
export async function GET() {
  return encaminhar('/admin/contas-encerradas')
}
