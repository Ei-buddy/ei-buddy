-- Avisos da mensalidade ja enviados por e-mail — RF-111, RF-116, NR-262.
--
-- A varredura roda todo dia, e a janela de cada aviso dura varios dias. Sem
-- lembrar do que saiu, o lojista receberia o mesmo e-mail toda manha — e
-- aprenderia a ignorar o que diz que o acesso vai ser bloqueado.
--
-- A chave e o ASSUNTO: a loja, o tipo de aviso e a data de que ele trata (o
-- vencimento, ou o fim do teste). A fatura do mes seguinte tem outra data, e
-- por isso avisa de novo.
--
-- Guarda que o aviso saiu, e nao o texto nem para quem foi: endereco de e-mail
-- ja mora em `users`, e copia-lo aqui seria mais um lugar para apagar.

CREATE TABLE subscription_notices (
  company_id     uuid NOT NULL REFERENCES companies (id) ON DELETE RESTRICT,
  kind           text NOT NULL
                   CHECK (kind IN ('trial_ending', 'invoice_due', 'overdue', 'block_soon', 'restricted')),
  reference_date date NOT NULL,
  sent_at        timestamptz NOT NULL,

  PRIMARY KEY (company_id, kind, reference_date)
);

SELECT enable_tenant_isolation('subscription_notices');

COMMENT ON TABLE subscription_notices IS
  'Avisos da mensalidade ja enviados, um por assunto (RF-111, RF-116). So o registro: nem texto, nem destinatario.';
