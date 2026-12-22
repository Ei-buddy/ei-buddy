-- Quando e por onde cada titulo foi cobrado pela ultima vez — RF-069, NR-271.
--
-- Nada guardava isso: o lojista cobrava pelo WhatsApp e, no dia seguinte, nem a
-- ficha nem a lista diziam que ja tinha cobrado. Quem cobra duas vezes no mesmo
-- dia perde o cliente, e quem nao lembra que cobrou nao cobra de novo.
--
-- Na propria linha do titulo, e nao em `customer_charges`: aquela tabela e a
-- cobranca com LINK de pagamento, e a maioria sai sem ele. E so a ultima, que e
-- o que o requisito pede e o que a lista precisa mostrar sem outra consulta.
--
-- Os canais:
--   whatsapp_loja     o lojista abriu a conversa no WhatsApp dele, com o texto pronto
--   whatsapp_eibuddy  o assistente mandou pelo numero do EiBuddy
--
-- `whatsapp_loja` diz que a conversa foi ABERTA com a mensagem. Quem aperta
-- "enviar" e o lojista, no aplicativo dele, e isso o sistema nao ve.

ALTER TABLE receivables
  ADD COLUMN last_charged_at     timestamptz,
  ADD COLUMN last_charge_channel text
    CHECK (last_charge_channel IN ('whatsapp_loja', 'whatsapp_eibuddy')),
  -- Data sem canal, ou canal sem data, e metade da resposta.
  ADD CONSTRAINT receivables_ultima_cobranca_inteira
    CHECK ((last_charged_at IS NULL) = (last_charge_channel IS NULL));

COMMENT ON COLUMN receivables.last_charged_at IS
  'Ultima cobranca deste titulo ao cliente (RF-069). Nulo = nunca cobrado.';
