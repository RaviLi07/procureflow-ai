-- ProcureFlow AI - 0001_init.sql
-- Complete 31-entity enterprise schema + role_permissions join table
-- Note: gen_random_uuid() is built-in in PostgreSQL 13+ (no pgcrypto extension required)

CREATE TABLE IF NOT EXISTS tenants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  gstin TEXT,
  pan TEXT,
  currency TEXT NOT NULL DEFAULT 'INR',
  fiscal_year_start_month INTEGER NOT NULL DEFAULT 4,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT,
  is_super_admin BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  reset_token_hash TEXT,
  reset_token_expires_at TIMESTAMPTZ,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  is_system BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS departments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  manager_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS product_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  parent_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  category_id UUID NOT NULL REFERENCES product_categories(id),
  unit_of_measure TEXT NOT NULL,
  hsn_sac_code TEXT,
  default_tax_rate NUMERIC(7,4) NOT NULL DEFAULT 18.0000,
  standard_unit_cost NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  reorder_level NUMERIC(14,4) NOT NULL DEFAULT 0.0000,
  reorder_quantity NUMERIC(14,4) NOT NULL DEFAULT 0.0000,
  is_batch_tracked BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sku)
);

CREATE TABLE IF NOT EXISTS warehouses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  address JSONB NOT NULL DEFAULT '{}'::jsonb,
  manager_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE IF NOT EXISTS suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  supplier_code TEXT NOT NULL,
  legal_name TEXT NOT NULL,
  trade_name TEXT,
  gstin TEXT,
  pan TEXT,
  email TEXT NOT NULL,
  phone TEXT,
  categories JSONB NOT NULL DEFAULT '[]'::jsonb,
  addresses JSONB NOT NULL DEFAULT '[]'::jsonb,
  bank_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  payment_terms_days INTEGER NOT NULL DEFAULT 30,
  verification_status TEXT NOT NULL DEFAULT 'PENDING',
  performance_score NUMERIC(7,4) NOT NULL DEFAULT 80.0000,
  on_time_delivery_rate NUMERIC(7,4) NOT NULL DEFAULT 100.0000,
  quality_rating NUMERIC(7,4) NOT NULL DEFAULT 100.0000,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, supplier_code)
);

CREATE TABLE IF NOT EXISTS memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id UUID NOT NULL REFERENCES roles(id),
  department_id UUID REFERENCES departments(id) ON DELETE SET NULL,
  supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  invite_token_hash TEXT,
  invited_by UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);

CREATE TABLE IF NOT EXISTS document_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size_bytes BIGINT NOT NULL,
  sha256_checksum TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  uploaded_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS document_records_entity_idx ON document_records(tenant_id, entity_type, entity_id);

CREATE TABLE IF NOT EXISTS supplier_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  document_type TEXT NOT NULL,
  document_record_id UUID NOT NULL REFERENCES document_records(id) ON DELETE CASCADE,
  verified_by UUID REFERENCES users(id) ON DELETE SET NULL,
  verified_at TIMESTAMPTZ,
  expiry_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  fiscal_year TEXT NOT NULL,
  category_id UUID REFERENCES product_categories(id) ON DELETE SET NULL,
  allocated_amount NUMERIC(18,4) NOT NULL,
  reserved_amount NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  spent_amount NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS budgets_dept_fy_cat_uq ON budgets(tenant_id, department_id, fiscal_year, category_id) WHERE category_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS budgets_dept_fy_nullcat_uq ON budgets(tenant_id, department_id, fiscal_year) WHERE category_id IS NULL;

CREATE TABLE IF NOT EXISTS approval_workflows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  department_id UUID REFERENCES departments(id) ON DELETE SET NULL,
  category_id UUID REFERENCES product_categories(id) ON DELETE SET NULL,
  min_amount NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  max_amount NUMERIC(18,4),
  steps_config JSONB NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS requisitions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pr_number TEXT NOT NULL,
  revision_number INTEGER NOT NULL DEFAULT 1,
  requester_id UUID NOT NULL REFERENCES users(id),
  department_id UUID NOT NULL REFERENCES departments(id),
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  category_id UUID REFERENCES product_categories(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  justification TEXT,
  required_delivery_date DATE NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  estimated_total NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  budget_id UUID REFERENCES budgets(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, pr_number)
);
CREATE INDEX IF NOT EXISTS requisitions_tenant_status_idx ON requisitions(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS requisition_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  requisition_id UUID NOT NULL REFERENCES requisitions(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  product_id UUID NOT NULL REFERENCES products(id),
  description TEXT,
  quantity NUMERIC(14,4) NOT NULL CHECK (quantity > 0),
  unit TEXT NOT NULL,
  estimated_unit_price NUMERIC(18,4) NOT NULL CHECK (estimated_unit_price >= 0),
  estimated_line_total NUMERIC(18,4) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS approval_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  workflow_id UUID REFERENCES approval_workflows(id) ON DELETE SET NULL,
  step_order INTEGER NOT NULL,
  required_role_key TEXT NOT NULL,
  assigned_approver_id UUID REFERENCES users(id) ON DELETE SET NULL,
  acted_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  comments TEXT,
  acted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS approval_steps_entity_idx ON approval_steps(tenant_id, entity_type, entity_id);

CREATE TABLE IF NOT EXISTS rfqs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rfq_number TEXT NOT NULL,
  requisition_id UUID NOT NULL REFERENCES requisitions(id),
  title TEXT NOT NULL,
  notes TEXT,
  submission_deadline TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  created_by UUID NOT NULL REFERENCES users(id),
  awarded_quotation_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, rfq_number)
);
CREATE INDEX IF NOT EXISTS rfqs_tenant_status_idx ON rfqs(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS rfq_suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  rfq_id UUID NOT NULL REFERENCES rfqs(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  invited_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  response_status TEXT NOT NULL DEFAULT 'INVITED',
  UNIQUE (rfq_id, supplier_id)
);

CREATE TABLE IF NOT EXISTS quotations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  quote_number TEXT NOT NULL,
  rfq_id UUID NOT NULL REFERENCES rfqs(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL REFERENCES suppliers(id),
  currency TEXT NOT NULL DEFAULT 'INR',
  subtotal_amount NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  tax_amount NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  freight_amount NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  additional_charges NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  total_landed_cost NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  delivery_lead_days INTEGER NOT NULL,
  payment_terms TEXT NOT NULL,
  warranty_months INTEGER NOT NULL DEFAULT 0,
  valid_until DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'SUBMITTED',
  comparison_score NUMERIC(7,4),
  notes TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, quote_number)
);

CREATE TABLE IF NOT EXISTS quotation_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  quotation_id UUID NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
  requisition_item_id UUID NOT NULL REFERENCES requisition_items(id),
  product_id UUID NOT NULL REFERENCES products(id),
  quantity NUMERIC(14,4) NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(18,4) NOT NULL CHECK (unit_price >= 0),
  tax_rate NUMERIC(7,4) NOT NULL DEFAULT 18.0000,
  tax_amount NUMERIC(18,4) NOT NULL,
  line_total NUMERIC(18,4) NOT NULL
);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  po_number TEXT NOT NULL,
  revision_number INTEGER NOT NULL DEFAULT 1,
  parent_po_id UUID,
  requisition_id UUID NOT NULL REFERENCES requisitions(id),
  rfq_id UUID REFERENCES rfqs(id) ON DELETE SET NULL,
  quotation_id UUID REFERENCES quotations(id) ON DELETE SET NULL,
  supplier_id UUID NOT NULL REFERENCES suppliers(id),
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  currency TEXT NOT NULL DEFAULT 'INR',
  subtotal_amount NUMERIC(18,4) NOT NULL,
  tax_amount NUMERIC(18,4) NOT NULL,
  freight_amount NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  additional_charges NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  total_amount NUMERIC(18,4) NOT NULL,
  delivery_terms TEXT NOT NULL,
  payment_terms TEXT NOT NULL,
  expected_delivery_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  created_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  issued_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, po_number, revision_number)
);
CREATE INDEX IF NOT EXISTS purchase_orders_tenant_status_idx ON purchase_orders(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS po_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  line_number INTEGER NOT NULL,
  product_id UUID NOT NULL REFERENCES products(id),
  quantity_ordered NUMERIC(14,4) NOT NULL CHECK (quantity_ordered > 0),
  quantity_received NUMERIC(14,4) NOT NULL DEFAULT 0.0000,
  unit TEXT NOT NULL,
  unit_price NUMERIC(18,4) NOT NULL,
  tax_rate NUMERIC(7,4) NOT NULL,
  tax_amount NUMERIC(18,4) NOT NULL,
  line_total NUMERIC(18,4) NOT NULL
);

CREATE TABLE IF NOT EXISTS goods_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  grn_number TEXT NOT NULL,
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id),
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  received_by UUID NOT NULL REFERENCES users(id),
  delivery_challan_number TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  notes TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, grn_number)
);
CREATE INDEX IF NOT EXISTS goods_receipts_tenant_status_idx ON goods_receipts(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS goods_receipt_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  goods_receipt_id UUID NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
  po_item_id UUID NOT NULL REFERENCES po_items(id),
  product_id UUID NOT NULL REFERENCES products(id),
  quantity_received NUMERIC(14,4) NOT NULL CHECK (quantity_received >= 0),
  quantity_accepted NUMERIC(14,4) NOT NULL CHECK (quantity_accepted >= 0),
  quantity_damaged NUMERIC(14,4) NOT NULL DEFAULT 0.0000 CHECK (quantity_damaged >= 0),
  quantity_rejected NUMERIC(14,4) NOT NULL DEFAULT 0.0000 CHECK (quantity_rejected >= 0),
  batch_number TEXT,
  expiry_date DATE,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL REFERENCES warehouses(id),
  product_id UUID NOT NULL REFERENCES products(id),
  movement_type TEXT NOT NULL,
  quantity_delta NUMERIC(14,4) NOT NULL,
  unit_cost NUMERIC(18,4) NOT NULL,
  total_value_delta NUMERIC(18,4) NOT NULL,
  balance_after NUMERIC(14,4) NOT NULL CHECK (balance_after >= 0),
  batch_number TEXT,
  reference_type TEXT NOT NULL,
  reference_id UUID NOT NULL,
  reason TEXT,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_movements_wh_prod_idx ON stock_movements(tenant_id, warehouse_id, product_id, created_at DESC);

CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  internal_invoice_number TEXT NOT NULL,
  supplier_invoice_number TEXT NOT NULL,
  supplier_id UUID NOT NULL REFERENCES suppliers(id),
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id),
  invoice_date DATE NOT NULL,
  due_date DATE NOT NULL,
  supplier_gstin TEXT,
  currency TEXT NOT NULL DEFAULT 'INR',
  subtotal_amount NUMERIC(18,4) NOT NULL,
  tax_amount NUMERIC(18,4) NOT NULL,
  total_amount NUMERIC(18,4) NOT NULL,
  ocr_extracted_data JSONB,
  status TEXT NOT NULL DEFAULT 'UPLOADED',
  payment_status TEXT NOT NULL DEFAULT 'UNPAID',
  erp_handoff_ref TEXT,
  uploaded_by UUID NOT NULL REFERENCES users(id),
  approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  document_record_id UUID REFERENCES document_records(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, internal_invoice_number),
  UNIQUE (tenant_id, supplier_id, supplier_invoice_number)
);
CREATE INDEX IF NOT EXISTS invoices_tenant_status_idx ON invoices(tenant_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  po_item_id UUID REFERENCES po_items(id) ON DELETE SET NULL,
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  description TEXT NOT NULL,
  quantity NUMERIC(14,4) NOT NULL,
  unit_price NUMERIC(18,4) NOT NULL,
  tax_rate NUMERIC(7,4) NOT NULL,
  tax_amount NUMERIC(18,4) NOT NULL,
  line_total NUMERIC(18,4) NOT NULL
);

CREATE TABLE IF NOT EXISTS invoice_matches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  purchase_order_id UUID NOT NULL REFERENCES purchase_orders(id),
  grn_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  match_status TEXT NOT NULL,
  quantity_variance NUMERIC(14,4) NOT NULL DEFAULT 0.0000,
  price_variance NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  tax_variance NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  discrepancies JSONB NOT NULL DEFAULT '[]'::jsonb,
  exception_reason TEXT,
  resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  type TEXT NOT NULL,
  entity_type TEXT,
  entity_id UUID,
  is_read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_unread_idx ON notifications(tenant_id, user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_role TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  before_state JSONB,
  after_state JSONB,
  ip_address TEXT,
  request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_entity_idx ON audit_logs(tenant_id, entity_type, entity_id);
