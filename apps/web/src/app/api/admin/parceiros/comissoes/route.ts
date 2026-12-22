import { encaminhar } from '@/lib/bff'

/** O que cada Parceiro ganhou e ja recebeu — NR-279. So Super Admin. */
export async function GET() {
  return encaminhar('/admin/parceiros/comissoes')
}
