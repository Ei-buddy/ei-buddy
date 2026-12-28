-- A nota PEDIDA fica no banco antes de ir para a fila — TRI-038, NR-426.
--
-- Ate aqui a NFC-e so existia depois da resposta do provedor. Enquanto o pedido
-- andava na fila, o estorno nao via nota nenhuma, era aceito, e a nota saia
-- depois para uma venda estornada.
--
-- Agora o pedido abre uma linha `processing` com a venda TRAVADA, e o estorno
-- trava a mesma venda: um dos dois chega primeiro, e o outro enxerga.
--
--   last_sent_at   o ultimo envio ao provedor, carimbado ANTES de falar com ele.
--                  Nulo = certeza de que nada saiu, e o estorno retira o pedido.
--   sending_since  quem esta falando com o provedor agora. Vence sozinho.
--   withdrawn_at   o estorno pediu para parar. Dali em diante so se CONSULTA: a
--                  nota pode ter saido num envio cuja resposta se perdeu.
--
-- O conteudo da nota NAO fica aqui: ele se remonta da venda, e guarda-lo
-- duplicaria nome e CPF do cliente.
--
-- Reverter o codigo com nota `processing` no banco faz a versao antiga mostra-la
-- como emitida, sem numero. Antes de reverter, espere a fila esvaziar.

ALTER TABLE invoices
  ADD COLUMN requested_at  timestamptz,
  ADD COLUMN requested_by  uuid REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN last_sent_at  timestamptz,
  ADD COLUMN sending_since timestamptz,
  ADD COLUMN withdrawn_at  timestamptz;

ALTER TABLE invoices DROP CONSTRAINT invoices_status_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_status_check
  CHECK (status IN ('processing', 'authorized', 'contingency', 'rejected', 'cancelled'));
ALTER TABLE invoices ADD CONSTRAINT invoices_processando_tem_pedido
  CHECK (status <> 'processing' OR requested_at IS NOT NULL);

CREATE INDEX invoices_processando ON invoices (company_id, updated_at)
  WHERE status = 'processing';

-- A NFS-e ja gravava o pedido, mas sem travar a venda e sem saber se o envio
-- comecou. A que esta processando agora conta como enviada: na duvida, pergunta.
ALTER TABLE service_invoices
  ADD COLUMN last_sent_at timestamptz,
  ADD COLUMN withdrawn_at timestamptz;

UPDATE service_invoices SET last_sent_at = COALESCE(last_checked_at, requested_at)
 WHERE status = 'processing';

-- Que lojas tem nota parada, para o worker retomar sem abrir loja por loja. Como
-- `list_company_ids` (0020): SECURITY DEFINER estreita, `search_path` fixo, e so
-- o id da loja sai daqui.
CREATE FUNCTION list_companies_with_pending_invoices(p_environment text, p_quiet_before timestamptz)
  RETURNS TABLE (id uuid)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
    SELECT i.company_id
      FROM invoices i
     WHERE i.status = 'processing'
       AND i.environment = p_environment
       AND i.updated_at < p_quiet_before
     GROUP BY i.company_id
     ORDER BY min(i.updated_at)
  $$;

GRANT EXECUTE ON FUNCTION list_companies_with_pending_invoices(text, timestamptz) TO PUBLIC;

COMMENT ON FUNCTION list_companies_with_pending_invoices(text, timestamptz) IS
  'Ids das lojas com NFC-e pedida e parada, da mais antiga para a mais nova. So o id.';
COMMENT ON COLUMN invoices.last_sent_at IS
  'Ultimo envio ao provedor, gravado ANTES de enviar. Nulo = nunca saiu (TRI-038).';
COMMENT ON COLUMN invoices.withdrawn_at IS
  'O estorno parou os envios. So se consulta: a nota pode ter saido (TRI-038).';
