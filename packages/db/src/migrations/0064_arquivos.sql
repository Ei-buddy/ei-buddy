-- Foto do produto e anexo do chamado — NR-285, RF-017, US-062.
--
-- `attachments` existe desde a 0007 e nada escrevia nela: esperava um lugar
-- para os arquivos (DEC-030). A coluna guarda o CAMINHO, e nao o conteudo.
--
-- ## Quem aponta para quem
--
-- A 0007 previa `entity_type` + `entity_id`: o arquivo dizendo de quem ele e.
-- Fica ao contrario — o produto aponta para a foto, a mensagem para o anexo —
-- por dois motivos. Um par de texto e uuid nao tem chave estrangeira, entao
-- nada impediria o arquivo de apontar para um produto que nao existe. E o
-- arquivo sobe ANTES de o produto novo ou a mensagem existirem.
--
-- A tabela esta vazia em todo ambiente, entao trocar as colunas nao perde nada.
ALTER TABLE attachments
  DROP COLUMN entity_type,
  DROP COLUMN entity_id,
  -- Apagar aqui e apagar: o arquivo sai do disco junto, e uma linha marcada
  -- como apagada seria o registro de algo que nao existe mais.
  DROP COLUMN deleted_at,
  ADD COLUMN purpose text NOT NULL CHECK (purpose IN ('product', 'ticket')),
  ADD COLUMN file_name text NOT NULL CHECK (length(btrim(file_name)) BETWEEN 1 AND 200),
  ADD COLUMN created_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  ADD CONSTRAINT attachments_byte_size_positive CHECK (byte_size > 0),
  -- Alvo das chaves compostas abaixo.
  ADD CONSTRAINT attachments_company_id_unique UNIQUE (company_id, id);

-- A chave leva a empresa junto: a foto de um produto nunca e arquivo de outra
-- loja, mesmo que alguem mande o id dela no pedido.
ALTER TABLE products
  ADD COLUMN photo_id uuid,
  ADD CONSTRAINT products_photo_fkey
    FOREIGN KEY (company_id, photo_id) REFERENCES attachments (company_id, id) ON DELETE RESTRICT;
CREATE INDEX products_photo_idx ON products (company_id, photo_id) WHERE photo_id IS NOT NULL;

-- `ticket_messages.attachment` (texto) fica: nenhuma tela a preenche, mas a
-- versao anterior da api ainda a le, e a reversao de um deploy precisa dela.
ALTER TABLE ticket_messages
  ADD COLUMN attachment_id uuid,
  ADD CONSTRAINT ticket_messages_attachment_fkey
    FOREIGN KEY (company_id, attachment_id) REFERENCES attachments (company_id, id)
    ON DELETE RESTRICT;
CREATE INDEX ticket_messages_attachment_idx ON ticket_messages (company_id, attachment_id)
  WHERE attachment_id IS NOT NULL;

-- O Super Admin ve o anexo do chamado de qualquer loja — e so ele, e so anexo
-- que esta numa mensagem de chamado. Mesmo desenho da 0048: a checagem e aqui
-- dentro, e o papel da aplicacao continua sem enxergar outra loja.
CREATE FUNCTION platform_support_attachments(p_requested_by uuid, p_ticket_id uuid)
  RETURNS TABLE (
    message_id uuid,
    id uuid,
    file_name text,
    content_type text,
    byte_size integer
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT platform_admin_is(p_requested_by) THEN
      RAISE EXCEPTION 'Somente Super Admin ve os chamados da plataforma.';
    END IF;

    RETURN QUERY
    SELECT m.id, a.id, a.file_name, a.content_type, a.byte_size
      FROM ticket_messages m
      JOIN attachments a ON a.id = m.attachment_id
     WHERE m.ticket_id = p_ticket_id;
  END;
  $$;

CREATE FUNCTION platform_support_attachment_file(p_requested_by uuid, p_attachment_id uuid)
  RETURNS TABLE (file_name text, content_type text, byte_size integer, storage_path text)
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT platform_admin_is(p_requested_by) THEN
      RAISE EXCEPTION 'Somente Super Admin ve os chamados da plataforma.';
    END IF;

    RETURN QUERY
    SELECT a.file_name, a.content_type, a.byte_size, a.storage_path
      FROM attachments a
     WHERE a.id = p_attachment_id
       AND EXISTS (
         SELECT 1 FROM ticket_messages m
          WHERE m.company_id = a.company_id AND m.attachment_id = a.id
       );
  END;
  $$;

GRANT EXECUTE ON FUNCTION platform_support_attachments(uuid, uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION platform_support_attachment_file(uuid, uuid) TO PUBLIC;

COMMENT ON TABLE attachments IS
  'Arquivos da loja (NR-285). O conteudo fica no armazenamento, em storage_path; aqui fica quem enviou, o tipo e o tamanho.';
