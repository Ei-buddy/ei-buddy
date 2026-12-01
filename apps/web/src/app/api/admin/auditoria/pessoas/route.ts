import { encaminhar } from '@/lib/bff'

/** Quem agiu em todas as lojas, para o Super Admin — NR-251, DEC-033. */
export async function GET() {
  return encaminhar('/admin/auditoria/pessoas')
}
