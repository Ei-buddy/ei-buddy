-- Em que ambiente cada nota saiu — NR-264.
--
-- Homologacao e teste: a SEFAZ autoriza, devolve chave e PDF, e o documento
-- nao vale nada. Sem guardar o ambiente, virar `FISCAL_AMBIENTE` para producao
-- misturaria as duas coisas: a venda usada no teste nunca teria a nota de
-- verdade ("uma venda, uma nota"), o cancelamento iria perguntar em producao
-- por uma nota que so existe em homologacao, e o DRE contaria imposto de nota
-- de teste.
--
-- O que ja existe e tudo de homologacao: ate esta migration, nenhum ambiente
-- rodou com `FISCAL_AMBIENTE=producao`.
--
-- SEM valor padrao dali em diante: uma gravacao que esqueca de dizer o
-- ambiente tem de falhar, e nao entrar como teste em silencio.
--
-- Reverter o codigo para antes da NR-264 com esta migration aplicada faz a
-- gravacao de nota falhar (o `ON CONFLICT` antigo procura um indice que mudou).
-- O resto do sistema continua; a nota volta com a volta do codigo novo.

ALTER TABLE invoices
  ADD COLUMN environment text NOT NULL DEFAULT 'homologacao'
    CHECK (environment IN ('homologacao', 'producao'));
ALTER TABLE invoices ALTER COLUMN environment DROP DEFAULT;

ALTER TABLE service_invoices
  ADD COLUMN environment text NOT NULL DEFAULT 'homologacao'
    CHECK (environment IN ('homologacao', 'producao'));
ALTER TABLE service_invoices ALTER COLUMN environment DROP DEFAULT;

-- Uma venda, uma nota POR AMBIENTE. A idempotencia da RNF-043 continua onde
-- pesa: em producao segue sendo uma so.
DROP INDEX invoices_uma_por_venda;
CREATE UNIQUE INDEX invoices_uma_por_venda ON invoices (company_id, sale_id, environment);

ALTER TABLE service_invoices DROP CONSTRAINT service_invoices_uma_por_venda;
ALTER TABLE service_invoices
  ADD CONSTRAINT service_invoices_uma_por_venda UNIQUE (company_id, sale_id, environment);

COMMENT ON COLUMN invoices.environment IS
  'Ambiente em que a nota saiu. homologacao = teste, sem valor fiscal (NR-264).';
COMMENT ON COLUMN service_invoices.environment IS
  'Ambiente em que a nota saiu. homologacao = teste, sem valor fiscal (NR-264).';
