-- ProcureFlow AI - 0002_rls_and_triggers.sql
-- Non-superuser application role, PostgreSQL Row Level Security (RLS), and append-only ledger triggers

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'procureflow_app') THEN
    CREATE ROLE procureflow_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO procureflow_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO procureflow_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO procureflow_app;

-- Immutable append-only protection on stock_movements and audit_logs
CREATE OR REPLACE FUNCTION prevent_ledger_mutation()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Ledger table % is append-only; UPDATE and DELETE are forbidden', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_stock_movements_immutable ON stock_movements;
CREATE TRIGGER trg_stock_movements_immutable
  BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

-- Helper functions to read session tenant/role/supplier context safely
CREATE OR REPLACE FUNCTION app_current_tenant_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.current_tenant_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_current_role() RETURNS TEXT AS $$
  SELECT COALESCE(current_setting('app.current_role', true), '');
$$ LANGUAGE sql STABLE;

CREATE OR REPLACE FUNCTION app_current_supplier_id() RETURNS UUID AS $$
  SELECT NULLIF(current_setting('app.current_supplier_id', true), '')::uuid;
$$ LANGUAGE sql STABLE;

-- Security-definer sequential document number generator scoped strictly to app_current_tenant_id()
-- Needed so restrictive supplier RLS policies (e.g., on quotations) cannot cause duplicate sequence collisions.
CREATE OR REPLACE FUNCTION app_next_doc_number(
  p_tenant_id UUID,
  p_prefix TEXT,
  p_table TEXT,
  p_column TEXT
) RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ctx_tenant UUID;
  v_year INT;
  v_regex TEXT;
  v_max INT;
BEGIN
  v_ctx_tenant := app_current_tenant_id();
  IF current_user = 'procureflow_app' AND (v_ctx_tenant IS NULL OR v_ctx_tenant <> p_tenant_id) THEN
    RAISE EXCEPTION 'Cross-tenant document number generation forbidden';
  END IF;
  IF v_ctx_tenant IS NOT NULL AND v_ctx_tenant <> p_tenant_id THEN
    RAISE EXCEPTION 'Cross-tenant document number generation forbidden';
  END IF;

  IF NOT (
    (p_table = 'requisitions' AND p_column = 'pr_number') OR
    (p_table = 'rfqs' AND p_column = 'rfq_number') OR
    (p_table = 'quotations' AND p_column = 'quote_number') OR
    (p_table = 'purchase_orders' AND p_column = 'po_number') OR
    (p_table = 'goods_receipts' AND p_column = 'grn_number') OR
    (p_table = 'invoices' AND p_column = 'internal_invoice_number')
  ) THEN
    RAISE EXCEPTION 'Invalid document number target: %.%', p_table, p_column;
  END IF;

  IF p_prefix !~ '^[A-Z]{2,5}$' THEN
    RAISE EXCEPTION 'Invalid document prefix: %', p_prefix;
  END IF;

  v_year := EXTRACT(YEAR FROM timezone('UTC', now()))::int;
  v_regex := '^' || p_prefix || '-' || v_year::text || '-([0-9]+)$';

  PERFORM pg_advisory_xact_lock(hashtext(p_tenant_id::text || ':' || p_table || ':' || v_year::text));

  EXECUTE format(
    'SELECT COALESCE(MAX(NULLIF(substring(%I FROM $1), '''')::int), 0) FROM %I WHERE tenant_id = $2',
    p_column,
    p_table
  )
  INTO v_max
  USING v_regex, p_tenant_id;

  RETURN p_prefix || '-' || v_year::text || '-' || lpad((COALESCE(v_max, 0) + 1)::text, 4, '0');
END;
$$;

GRANT EXECUTE ON FUNCTION app_next_doc_number(UUID, TEXT, TEXT, TEXT) TO procureflow_app;

-- Enable & Force RLS on all tenant-owned tables
DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'departments', 'product_categories', 'products', 'warehouses', 'suppliers',
    'memberships', 'document_records', 'supplier_documents', 'budgets',
    'approval_workflows', 'requisitions', 'requisition_items', 'approval_steps',
    'rfqs', 'rfq_suppliers', 'quotations', 'quotation_items',
    'purchase_orders', 'po_items', 'goods_receipts', 'goods_receipt_items',
    'stock_movements', 'invoices', 'invoice_items', 'invoice_matches', 'notifications'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_policy ON %I USING (tenant_id = app_current_tenant_id()) WITH CHECK (tenant_id = app_current_tenant_id())',
      tbl
    );
  END LOOP;
END $$;

-- Supplier row-level scoping policies (applied restrictively when role = SUPPLIER)
DROP POLICY IF EXISTS supplier_self_scope_suppliers ON suppliers;
CREATE POLICY supplier_self_scope_suppliers ON suppliers AS RESTRICTIVE
  USING (app_current_role() <> 'SUPPLIER' OR id = app_current_supplier_id());

DROP POLICY IF EXISTS supplier_self_scope_rfq_suppliers ON rfq_suppliers;
CREATE POLICY supplier_self_scope_rfq_suppliers ON rfq_suppliers AS RESTRICTIVE
  USING (app_current_role() <> 'SUPPLIER' OR supplier_id = app_current_supplier_id());

DROP POLICY IF EXISTS supplier_self_scope_quotations ON quotations;
CREATE POLICY supplier_self_scope_quotations ON quotations AS RESTRICTIVE
  USING (app_current_role() <> 'SUPPLIER' OR supplier_id = app_current_supplier_id())
  WITH CHECK (app_current_role() <> 'SUPPLIER' OR supplier_id = app_current_supplier_id());

DROP POLICY IF EXISTS supplier_self_scope_purchase_orders ON purchase_orders;
CREATE POLICY supplier_self_scope_purchase_orders ON purchase_orders AS RESTRICTIVE
  USING (app_current_role() <> 'SUPPLIER' OR supplier_id = app_current_supplier_id());

DROP POLICY IF EXISTS supplier_self_scope_invoices ON invoices;
CREATE POLICY supplier_self_scope_invoices ON invoices AS RESTRICTIVE
  USING (app_current_role() <> 'SUPPLIER' OR supplier_id = app_current_supplier_id());

DROP POLICY IF EXISTS supplier_self_scope_goods_receipts ON goods_receipts;
CREATE POLICY supplier_self_scope_goods_receipts ON goods_receipts AS RESTRICTIVE
  USING (
    app_current_role() <> 'SUPPLIER'
    OR EXISTS (
      SELECT 1
      FROM purchase_orders po
      WHERE po.id = goods_receipts.purchase_order_id
        AND po.supplier_id = app_current_supplier_id()
    )
  );

-- Audit logs RLS: tenant-isolated when tenant context is set, or super admin platform access
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audit_logs_tenant_policy ON audit_logs;
CREATE POLICY audit_logs_tenant_policy ON audit_logs
  USING (
    app_current_role() = 'SUPER_ADMIN'
    OR tenant_id = app_current_tenant_id()
  )
  WITH CHECK (
    app_current_role() = 'SUPER_ADMIN'
    OR tenant_id = app_current_tenant_id()
    OR tenant_id IS NULL
  );
