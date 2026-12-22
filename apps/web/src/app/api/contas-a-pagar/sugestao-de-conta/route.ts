import { encaminhar } from '@/lib/bff'

/** O plano de conta que a loja costuma usar com este fornecedor — RF-084. */
export async function GET(request: Request) {
  const fornecedor = new URL(request.url).searchParams.get('fornecedor') ?? ''
  return encaminhar(
    `/lancamentos/payable/sugestao-de-conta?counterparty=${encodeURIComponent(fornecedor)}`,
  )
}
