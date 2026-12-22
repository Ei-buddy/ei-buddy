-- Super Admin le anexo de outra loja — DEC-030.
--
-- Mesmo caminho da 0048 para chamados: funcao SECURITY DEFINER que confere
-- `platform_admin_is` DENTRO do banco antes de atravessar empresas. Sem ela,
-- `current_company_id()` (0001) lanca quando `app.company_id` nao esta
-- definido — e e assim que a rota da plataforma leria o inbox de chamados de
-- qualquer loja, mas nao conseguiria abrir o anexo anexado a essa conversa.
--
-- So leitura: a plataforma nunca GRAVA anexo em nome de uma loja.

CREATE OR REPLACE FUNCTION platform_attachment_find(p_requested_by uuid, p_attachment_id uuid)
  RETURNS TABLE (
    id uuid,
    company_id uuid,
    storage_path text,
    content_type text,
    byte_size integer,
    entity_type text,
    entity_id uuid,
    created_at timestamptz
  )
  LANGUAGE plpgsql
  STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public
  AS $$
  BEGIN
    IF NOT platform_admin_is(p_requested_by) THEN
      RAISE EXCEPTION 'Somente Super Admin le anexo de outra loja.';
    END IF;

    RETURN QUERY
    SELECT a.id, a.company_id, a.storage_path, a.content_type, a.byte_size,
           a.entity_type, a.entity_id, a.created_at
      FROM attachments a
     WHERE a.id = p_attachment_id
       AND a.deleted_at IS NULL;
  END;
  $$;

-- Executavel por todos, como as da 0008 e da 0048: quem decide e a checagem la dentro.
GRANT EXECUTE ON FUNCTION platform_attachment_find(uuid, uuid) TO PUBLIC;

COMMENT ON FUNCTION platform_attachment_find(uuid, uuid) IS
  'Anexo de qualquer loja para o Super Admin (DEC-030) — usado pelo inbox de chamados da plataforma.';
