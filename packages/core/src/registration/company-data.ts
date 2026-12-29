import type { CompanyOutput } from '@na-regua/contracts'

const isFilled = (value: string | null): boolean => value !== null && value.trim() !== ''

/**
 * Os dados da empresa estao completos? — FR-025, segunda etapa do funil.
 *
 * Identificacao, contato e endereco inteiro (o complemento e opcional). As
 * inscricoes, o ramo e os campos da NFS-e ficam de fora: MEI nao tem inscricao
 * estadual e loja que so vende mercadoria nao tem municipal, entao exigi-los
 * deixaria loja em ordem parada no funil para sempre.
 */
export function isCompanyDataComplete(
  company: Pick<CompanyOutput, 'legalName' | 'cnpj' | 'email' | 'phone' | 'address'>,
): boolean {
  const { zipCode, street, number, district, city, state } = company.address
  return [
    company.legalName,
    company.cnpj,
    company.email,
    company.phone,
    zipCode,
    street,
    number,
    district,
    city,
    state,
  ].every(isFilled)
}
