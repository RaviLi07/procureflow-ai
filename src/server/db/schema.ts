import {
  pgTable,
  uuid,
  text,
  boolean,
  integer,
  bigint,
  numeric,
  date,
  timestamp,
  jsonb,
  uniqueIndex,
  index,
  primaryKey,
} from "drizzle-orm/pg-core";

export const tenants = pgTable("tenants", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  gstin: text("gstin"),
  pan: text("pan"),
  currency: text("currency").notNull().default("INR"),
  fiscalYearStartMonth: integer("fiscal_year_start_month").notNull().default(4),
  status: text("status").notNull().default("ACTIVE"),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  fullName: text("full_name").notNull(),
  phone: text("phone"),
  isSuperAdmin: boolean("is_super_admin").notNull().default(false),
  isActive: boolean("is_active").notNull().default(true),
  resetTokenHash: text("reset_token_hash"),
  resetTokenExpiresAt: timestamp("reset_token_expires_at", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const roles = pgTable("roles", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  isSystem: boolean("is_system").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const permissions = pgTable("permissions", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: text("key").notNull().unique(),
  module: text("module").notNull(),
  description: text("description"),
});

export const rolePermissions = pgTable(
  "role_permissions",
  {
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permissionId: uuid("permission_id")
      .notNull()
      .references(() => permissions.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionId] })]
);

export const departments = pgTable(
  "departments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    managerUserId: uuid("manager_user_id").references(() => users.id, { onDelete: "set null" }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("departments_tenant_code_uq").on(t.tenantId, t.code)]
);

export const productCategories = pgTable(
  "product_categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    parentId: uuid("parent_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("product_categories_tenant_code_uq").on(t.tenantId, t.code)]
);

export const products = pgTable(
  "products",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    sku: text("sku").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => productCategories.id),
    unitOfMeasure: text("unit_of_measure").notNull(),
    hsnSacCode: text("hsn_sac_code"),
    defaultTaxRate: numeric("default_tax_rate", { precision: 7, scale: 4 }).notNull().default("18.0000"),
    standardUnitCost: numeric("standard_unit_cost", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    reorderLevel: numeric("reorder_level", { precision: 14, scale: 4 }).notNull().default("0.0000"),
    reorderQuantity: numeric("reorder_quantity", { precision: 14, scale: 4 }).notNull().default("0.0000"),
    isBatchTracked: boolean("is_batch_tracked").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("products_tenant_sku_uq").on(t.tenantId, t.sku)]
);

export const warehouses = pgTable(
  "warehouses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    address: jsonb("address").$type<Record<string, string>>().notNull().default({}),
    managerUserId: uuid("manager_user_id").references(() => users.id, { onDelete: "set null" }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("warehouses_tenant_code_uq").on(t.tenantId, t.code)]
);

export const suppliers = pgTable(
  "suppliers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    supplierCode: text("supplier_code").notNull(),
    legalName: text("legal_name").notNull(),
    tradeName: text("trade_name"),
    gstin: text("gstin"),
    pan: text("pan"),
    email: text("email").notNull(),
    phone: text("phone"),
    categories: jsonb("categories").$type<string[]>().notNull().default([]),
    addresses: jsonb("addresses").$type<Array<Record<string, string>>>().notNull().default([]),
    bankDetails: jsonb("bank_details").$type<Record<string, string>>().notNull().default({}),
    paymentTermsDays: integer("payment_terms_days").notNull().default(30),
    verificationStatus: text("verification_status").notNull().default("PENDING"),
    performanceScore: numeric("performance_score", { precision: 7, scale: 4 }).notNull().default("80.0000"),
    onTimeDeliveryRate: numeric("on_time_delivery_rate", { precision: 7, scale: 4 }).notNull().default("100.0000"),
    qualityRating: numeric("quality_rating", { precision: 7, scale: 4 }).notNull().default("100.0000"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("suppliers_tenant_code_uq").on(t.tenantId, t.supplierCode)]
);

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id),
    departmentId: uuid("department_id").references(() => departments.id, { onDelete: "set null" }),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    status: text("status").notNull().default("ACTIVE"),
    inviteTokenHash: text("invite_token_hash"),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("memberships_tenant_user_uq").on(t.tenantId, t.userId)]
);

export const documentRecords = pgTable(
  "document_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    fileName: text("file_name").notNull(),
    mimeType: text("mime_type").notNull(),
    fileSizeBytes: bigint("file_size_bytes", { mode: "number" }).notNull(),
    sha256Checksum: text("sha256_checksum").notNull(),
    storageKey: text("storage_key").notNull(),
    uploadedBy: uuid("uploaded_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("document_records_entity_idx").on(t.tenantId, t.entityType, t.entityId)]
);

export const supplierDocuments = pgTable("supplier_documents", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  supplierId: uuid("supplier_id")
    .notNull()
    .references(() => suppliers.id, { onDelete: "cascade" }),
  documentType: text("document_type").notNull(),
  documentRecordId: uuid("document_record_id")
    .notNull()
    .references(() => documentRecords.id, { onDelete: "cascade" }),
  verifiedBy: uuid("verified_by").references(() => users.id, { onDelete: "set null" }),
  verifiedAt: timestamp("verified_at", { withTimezone: true }),
  expiryDate: date("expiry_date"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const budgets = pgTable("budgets", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  departmentId: uuid("department_id")
    .notNull()
    .references(() => departments.id, { onDelete: "cascade" }),
  fiscalYear: text("fiscal_year").notNull(),
  categoryId: uuid("category_id").references(() => productCategories.id, { onDelete: "set null" }),
  allocatedAmount: numeric("allocated_amount", { precision: 18, scale: 4 }).notNull(),
  reservedAmount: numeric("reserved_amount", { precision: 18, scale: 4 }).notNull().default("0.0000"),
  spentAmount: numeric("spent_amount", { precision: 18, scale: 4 }).notNull().default("0.0000"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const approvalWorkflows = pgTable("approval_workflows", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  departmentId: uuid("department_id").references(() => departments.id, { onDelete: "set null" }),
  categoryId: uuid("category_id").references(() => productCategories.id, { onDelete: "set null" }),
  minAmount: numeric("min_amount", { precision: 18, scale: 4 }).notNull().default("0.0000"),
  maxAmount: numeric("max_amount", { precision: 18, scale: 4 }),
  stepsConfig: jsonb("steps_config")
    .$type<Array<{ stepOrder: number; roleKey: string; approverUserId?: string | null; mandatory: boolean }>>()
    .notNull(),
  priority: integer("priority").notNull().default(100),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const requisitions = pgTable(
  "requisitions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    prNumber: text("pr_number").notNull(),
    revisionNumber: integer("revision_number").notNull().default(1),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => users.id),
    departmentId: uuid("department_id")
      .notNull()
      .references(() => departments.id),
    warehouseId: uuid("warehouse_id")
      .notNull()
      .references(() => warehouses.id),
    categoryId: uuid("category_id").references(() => productCategories.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    justification: text("justification"),
    requiredDeliveryDate: date("required_delivery_date").notNull(),
    currency: text("currency").notNull().default("INR"),
    estimatedTotal: numeric("estimated_total", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    status: text("status").notNull().default("DRAFT"),
    budgetId: uuid("budget_id").references(() => budgets.id, { onDelete: "set null" }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("requisitions_tenant_pr_uq").on(t.tenantId, t.prNumber),
    index("requisitions_tenant_status_idx").on(t.tenantId, t.status, t.createdAt),
  ]
);

export const requisitionItems = pgTable("requisition_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  requisitionId: uuid("requisition_id")
    .notNull()
    .references(() => requisitions.id, { onDelete: "cascade" }),
  lineNumber: integer("line_number").notNull(),
  productId: uuid("product_id")
    .notNull()
    .references(() => products.id),
  description: text("description"),
  quantity: numeric("quantity", { precision: 14, scale: 4 }).notNull(),
  unit: text("unit").notNull(),
  estimatedUnitPrice: numeric("estimated_unit_price", { precision: 18, scale: 4 }).notNull(),
  estimatedLineTotal: numeric("estimated_line_total", { precision: 18, scale: 4 }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const approvalSteps = pgTable(
  "approval_steps",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    workflowId: uuid("workflow_id").references(() => approvalWorkflows.id, { onDelete: "set null" }),
    stepOrder: integer("step_order").notNull(),
    requiredRoleKey: text("required_role_key").notNull(),
    assignedApproverId: uuid("assigned_approver_id").references(() => users.id, { onDelete: "set null" }),
    actedByUserId: uuid("acted_by_user_id").references(() => users.id, { onDelete: "set null" }),
    status: text("status").notNull().default("PENDING"),
    comments: text("comments"),
    actedAt: timestamp("acted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("approval_steps_entity_idx").on(t.tenantId, t.entityType, t.entityId)]
);

export const rfqs = pgTable(
  "rfqs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    rfqNumber: text("rfq_number").notNull(),
    requisitionId: uuid("requisition_id")
      .notNull()
      .references(() => requisitions.id),
    title: text("title").notNull(),
    notes: text("notes"),
    submissionDeadline: timestamp("submission_deadline", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("DRAFT"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    awardedQuotationId: uuid("awarded_quotation_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("rfqs_tenant_number_uq").on(t.tenantId, t.rfqNumber),
    index("rfqs_tenant_status_idx").on(t.tenantId, t.status, t.createdAt),
  ]
);

export const rfqSuppliers = pgTable(
  "rfq_suppliers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "cascade" }),
    invitedAt: timestamp("invited_at", { withTimezone: true }).notNull().defaultNow(),
    responseStatus: text("response_status").notNull().default("INVITED"),
  },
  (t) => [uniqueIndex("rfq_suppliers_rfq_sup_uq").on(t.rfqId, t.supplierId)]
);

export const quotations = pgTable(
  "quotations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    quoteNumber: text("quote_number").notNull(),
    rfqId: uuid("rfq_id")
      .notNull()
      .references(() => rfqs.id, { onDelete: "cascade" }),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    currency: text("currency").notNull().default("INR"),
    subtotalAmount: numeric("subtotal_amount", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    taxAmount: numeric("tax_amount", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    freightAmount: numeric("freight_amount", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    additionalCharges: numeric("additional_charges", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    totalLandedCost: numeric("total_landed_cost", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    deliveryLeadDays: integer("delivery_lead_days").notNull(),
    paymentTerms: text("payment_terms").notNull(),
    warrantyMonths: integer("warranty_months").notNull().default(0),
    validUntil: date("valid_until").notNull(),
    status: text("status").notNull().default("SUBMITTED"),
    comparisonScore: numeric("comparison_score", { precision: 7, scale: 4 }),
    notes: text("notes"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("quotations_tenant_number_uq").on(t.tenantId, t.quoteNumber)]
);

export const quotationItems = pgTable("quotation_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  quotationId: uuid("quotation_id")
    .notNull()
    .references(() => quotations.id, { onDelete: "cascade" }),
  requisitionItemId: uuid("requisition_item_id")
    .notNull()
    .references(() => requisitionItems.id),
  productId: uuid("product_id")
    .notNull()
    .references(() => products.id),
  quantity: numeric("quantity", { precision: 14, scale: 4 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 18, scale: 4 }).notNull(),
  taxRate: numeric("tax_rate", { precision: 7, scale: 4 }).notNull().default("18.0000"),
  taxAmount: numeric("tax_amount", { precision: 18, scale: 4 }).notNull(),
  lineTotal: numeric("line_total", { precision: 18, scale: 4 }).notNull(),
});

export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    poNumber: text("po_number").notNull(),
    revisionNumber: integer("revision_number").notNull().default(1),
    parentPoId: uuid("parent_po_id"),
    requisitionId: uuid("requisition_id")
      .notNull()
      .references(() => requisitions.id),
    rfqId: uuid("rfq_id").references(() => rfqs.id, { onDelete: "set null" }),
    quotationId: uuid("quotation_id").references(() => quotations.id, { onDelete: "set null" }),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    warehouseId: uuid("warehouse_id")
      .notNull()
      .references(() => warehouses.id),
    currency: text("currency").notNull().default("INR"),
    subtotalAmount: numeric("subtotal_amount", { precision: 18, scale: 4 }).notNull(),
    taxAmount: numeric("tax_amount", { precision: 18, scale: 4 }).notNull(),
    freightAmount: numeric("freight_amount", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    additionalCharges: numeric("additional_charges", { precision: 18, scale: 4 }).notNull().default("0.0000"),
    totalAmount: numeric("total_amount", { precision: 18, scale: 4 }).notNull(),
    deliveryTerms: text("delivery_terms").notNull(),
    paymentTerms: text("payment_terms").notNull(),
    expectedDeliveryDate: date("expected_delivery_date").notNull(),
    status: text("status").notNull().default("DRAFT"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    issuedAt: timestamp("issued_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("purchase_orders_tenant_po_rev_uq").on(t.tenantId, t.poNumber, t.revisionNumber),
    index("purchase_orders_tenant_status_idx").on(t.tenantId, t.status, t.createdAt),
  ]
);

export const poItems = pgTable("po_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  purchaseOrderId: uuid("purchase_order_id")
    .notNull()
    .references(() => purchaseOrders.id, { onDelete: "cascade" }),
  lineNumber: integer("line_number").notNull(),
  productId: uuid("product_id")
    .notNull()
    .references(() => products.id),
  quantityOrdered: numeric("quantity_ordered", { precision: 14, scale: 4 }).notNull(),
  quantityReceived: numeric("quantity_received", { precision: 14, scale: 4 }).notNull().default("0.0000"),
  unit: text("unit").notNull(),
  unitPrice: numeric("unit_price", { precision: 18, scale: 4 }).notNull(),
  taxRate: numeric("tax_rate", { precision: 7, scale: 4 }).notNull(),
  taxAmount: numeric("tax_amount", { precision: 18, scale: 4 }).notNull(),
  lineTotal: numeric("line_total", { precision: 18, scale: 4 }).notNull(),
});

export const goodsReceipts = pgTable(
  "goods_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    grnNumber: text("grn_number").notNull(),
    purchaseOrderId: uuid("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id),
    warehouseId: uuid("warehouse_id")
      .notNull()
      .references(() => warehouses.id),
    receivedBy: uuid("received_by")
      .notNull()
      .references(() => users.id),
    deliveryChallanNumber: text("delivery_challan_number"),
    status: text("status").notNull().default("DRAFT"),
    notes: text("notes"),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("goods_receipts_tenant_number_uq").on(t.tenantId, t.grnNumber),
    index("goods_receipts_tenant_status_idx").on(t.tenantId, t.status, t.createdAt),
  ]
);

export const goodsReceiptItems = pgTable("goods_receipt_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  goodsReceiptId: uuid("goods_receipt_id")
    .notNull()
    .references(() => goodsReceipts.id, { onDelete: "cascade" }),
  poItemId: uuid("po_item_id")
    .notNull()
    .references(() => poItems.id),
  productId: uuid("product_id")
    .notNull()
    .references(() => products.id),
  quantityReceived: numeric("quantity_received", { precision: 14, scale: 4 }).notNull(),
  quantityAccepted: numeric("quantity_accepted", { precision: 14, scale: 4 }).notNull(),
  quantityDamaged: numeric("quantity_damaged", { precision: 14, scale: 4 }).notNull().default("0.0000"),
  quantityRejected: numeric("quantity_rejected", { precision: 14, scale: 4 }).notNull().default("0.0000"),
  batchNumber: text("batch_number"),
  expiryDate: date("expiry_date"),
  notes: text("notes"),
});

export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    warehouseId: uuid("warehouse_id")
      .notNull()
      .references(() => warehouses.id),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    movementType: text("movement_type").notNull(),
    quantityDelta: numeric("quantity_delta", { precision: 14, scale: 4 }).notNull(),
    unitCost: numeric("unit_cost", { precision: 18, scale: 4 }).notNull(),
    totalValueDelta: numeric("total_value_delta", { precision: 18, scale: 4 }).notNull(),
    balanceAfter: numeric("balance_after", { precision: 14, scale: 4 }).notNull(),
    batchNumber: text("batch_number"),
    referenceType: text("reference_type").notNull(),
    referenceId: uuid("reference_id").notNull(),
    reason: text("reason"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("stock_movements_wh_prod_idx").on(t.tenantId, t.warehouseId, t.productId, t.createdAt)]
);

export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    internalInvoiceNumber: text("internal_invoice_number").notNull(),
    supplierInvoiceNumber: text("supplier_invoice_number").notNull(),
    supplierId: uuid("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    purchaseOrderId: uuid("purchase_order_id")
      .notNull()
      .references(() => purchaseOrders.id),
    invoiceDate: date("invoice_date").notNull(),
    dueDate: date("due_date").notNull(),
    supplierGstin: text("supplier_gstin"),
    currency: text("currency").notNull().default("INR"),
    subtotalAmount: numeric("subtotal_amount", { precision: 18, scale: 4 }).notNull(),
    taxAmount: numeric("tax_amount", { precision: 18, scale: 4 }).notNull(),
    totalAmount: numeric("total_amount", { precision: 18, scale: 4 }).notNull(),
    ocrExtractedData: jsonb("ocr_extracted_data").$type<Record<string, unknown>>(),
    status: text("status").notNull().default("UPLOADED"),
    paymentStatus: text("payment_status").notNull().default("UNPAID"),
    erpHandoffRef: text("erp_handoff_ref"),
    uploadedBy: uuid("uploaded_by")
      .notNull()
      .references(() => users.id),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    documentRecordId: uuid("document_record_id").references(() => documentRecords.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("invoices_tenant_internal_uq").on(t.tenantId, t.internalInvoiceNumber),
    uniqueIndex("invoices_tenant_supplier_inv_uq").on(t.tenantId, t.supplierId, t.supplierInvoiceNumber),
    index("invoices_tenant_status_idx").on(t.tenantId, t.status, t.createdAt),
  ]
);

export const invoiceItems = pgTable("invoice_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  invoiceId: uuid("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "cascade" }),
  poItemId: uuid("po_item_id").references(() => poItems.id, { onDelete: "set null" }),
  productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
  description: text("description").notNull(),
  quantity: numeric("quantity", { precision: 14, scale: 4 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 18, scale: 4 }).notNull(),
  taxRate: numeric("tax_rate", { precision: 7, scale: 4 }).notNull(),
  taxAmount: numeric("tax_amount", { precision: 18, scale: 4 }).notNull(),
  lineTotal: numeric("line_total", { precision: 18, scale: 4 }).notNull(),
});

export const invoiceMatches = pgTable("invoice_matches", {
  id: uuid("id").defaultRandom().primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  invoiceId: uuid("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "cascade" }),
  purchaseOrderId: uuid("purchase_order_id")
    .notNull()
    .references(() => purchaseOrders.id),
  grnIds: jsonb("grn_ids").$type<string[]>().notNull().default([]),
  matchStatus: text("match_status").notNull(),
  quantityVariance: numeric("quantity_variance", { precision: 14, scale: 4 }).notNull().default("0.0000"),
  priceVariance: numeric("price_variance", { precision: 18, scale: 4 }).notNull().default("0.0000"),
  taxVariance: numeric("tax_variance", { precision: 18, scale: 4 }).notNull().default("0.0000"),
  discrepancies: jsonb("discrepancies").$type<Array<Record<string, unknown>>>().notNull().default([]),
  exceptionReason: text("exception_reason"),
  resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    message: text("message").notNull(),
    type: text("type").notNull(),
    entityType: text("entity_type"),
    entityId: uuid("entity_id"),
    isRead: boolean("is_read").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notifications_user_unread_idx").on(t.tenantId, t.userId, t.isRead, t.createdAt)]
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    actorRole: text("actor_role"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id"),
    beforeState: jsonb("before_state").$type<Record<string, unknown> | null>(),
    afterState: jsonb("after_state").$type<Record<string, unknown> | null>(),
    ipAddress: text("ip_address"),
    requestId: text("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_logs_entity_idx").on(t.tenantId, t.entityType, t.entityId)]
);
