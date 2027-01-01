"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  isUniqueConstraintError,
  nextNumber,
  nextSku,
  retryOnUniqueConstraint,
  usedInventorySkus,
} from "@/lib/business";
import { requireCompany } from "@/lib/company";
import { toCents } from "@/lib/money";
import {
  DEFERRED_PAYMENT_CODE,
  DEFERRED_PAYMENT_LABEL,
  ensureWalkInCustomer,
} from "@/lib/receivables";
import { nextCategoryColor, PRODUCT_IMAGE_MAX_BYTES, RECEIPT_UPLOAD_MAX_BYTES } from "@/lib/settings";
import { parseSupplyLinesJson, quotationEquipmentExpenseAmount } from "@/lib/supply-lines";
import { jobPaymentsComplete, resolveJobStatus } from "@/lib/job-status";
import { appTodayIsoDate, parseFormDate, parseFormDateOrNow } from "@/lib/timezone";
import {
  isOwnerDrawingsCustomer,
  isOwnerEmployee,
  isSystemEmployee,
  MANAGER_OWNER_CUSTOMER_NAME,
  OWNER_POSITION_LABEL,
  PAYMENT_KIND_OPERATIONAL,
  PAYMENT_KIND_SALARY,
  PAYMENT_KIND_LOAN,
  PAYMENT_KIND_LOAN_REPAY,
  PAYMENT_KIND_EQUITY,
} from "@/lib/owner-drawings";
import {
  applyOptionQtyDelta,
  assignOptionSkus,
  coerceVariableOption,
  effectiveProductUnitCost,
  findOptionForVariantLabel,
  hasOptionStock,
  parseVariableOptions,
  parseVariantFromDescription,
  resolveOptionUnitPrice,
  resolveSaleUnitCost,
  serializeVariableOptions,
  sumOptionStock,
  type ProductVariableDef,
  type VariableOption,
} from "@/lib/product-variables";
import { voidJournal } from "@/lib/ledger";
import { salesTaxCents } from "@/lib/sales-tax";
import {
  postDeferredSupplierToLedger,
  postExpenseToLedger,
  postInvoiceIssueToLedger,
  postPayableSettlementToLedger,
  postReceivableCashToLedger,
  postSalaryToLedger,
  postLoanProceedsToLedger,
  postLoanRepaymentToLedger,
  postOwnerCapitalToLedger,
  postSaleToLedger,
} from "@/lib/ledger-post";

const IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"]);
const RECEIPT_MIME = new Set([...IMAGE_MIME, "application/pdf"]);

async function productImageFromForm(formData: FormData): Promise<string | null | undefined> {
  if (formData.get("removeImage") === "on") return null;
  const file = formData.get("image");
  if (!(file instanceof File) || file.size === 0) return undefined;
  if (!IMAGE_MIME.has(file.type)) {
    throw new Error("Product photo must be a PNG, JPEG, WebP, or GIF image");
  }
  if (file.size > PRODUCT_IMAGE_MAX_BYTES) {
    throw new Error(`Product photo must be ${Math.round(PRODUCT_IMAGE_MAX_BYTES / 1000)}KB or smaller`);
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  return `data:${file.type};base64,${buffer.toString("base64")}`;
}

async function receiptFromForm(formData: FormData): Promise<string | null | undefined> {
  if (formData.get("removeReceipt") === "on") return null;
  const file = formData.get("receipt");
  if (!(file instanceof File) || file.size === 0) return undefined;
  if (!RECEIPT_MIME.has(file.type)) {
    throw new Error("Receipt must be a PNG, JPEG, WebP, GIF, or PDF file");
  }
  if (file.size > RECEIPT_UPLOAD_MAX_BYTES) {
    throw new Error(
      `Receipt must be ${Math.round(RECEIPT_UPLOAD_MAX_BYTES / 1000)}KB or smaller`,
    );
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  return `data:${file.type};base64,${buffer.toString("base64")}`;
}

function dollarsToCents(value: FormDataEntryValue | null): number {
  const n = Number(value ?? 0);
  return toCents(Number.isFinite(n) ? n : 0);
}

function optionalFormDate(value: FormDataEntryValue | null): Date | null {
  return parseFormDate(value);
}

function optionalFormString(value: FormDataEntryValue | null): string | null {
  const raw = String(value || "").trim();
  return raw || null;
}

function customerResidenceFromForm(formData: FormData) {
  const dateOfBirth = optionalFormDate(formData.get("dateOfBirth"));
  if (dateOfBirth && appTodayIsoDate(dateOfBirth) > appTodayIsoDate()) {
    throw new Error("Date of birth cannot be in the future");
  }
  return {
    dateOfBirth,
    country: optionalFormString(formData.get("country")),
  };
}

function employeeProfileFromForm(formData: FormData) {
  return {
    firstName: String(formData.get("firstName") || "").trim(),
    lastName: String(formData.get("lastName") || "").trim(),
    email: optionalFormString(formData.get("email")),
    phone: optionalFormString(formData.get("phone")),
    role: optionalFormString(formData.get("role")),
    hourlyRate: dollarsToCents(formData.get("hourlyRate")),
    dateOfEngagement: optionalFormDate(formData.get("dateOfEngagement")),
    dateOfTermination: optionalFormDate(formData.get("dateOfTermination")),
    nisNumber: optionalFormString(formData.get("nisNumber")),
    payeNumber: optionalFormString(formData.get("payeNumber")),
    bankAccountNumber: optionalFormString(formData.get("bankAccountNumber")),
    bankName: optionalFormString(formData.get("bankName")),
    bankBranch: optionalFormString(formData.get("bankBranch")),
  };
}

/** Recompute and persist job status from engagement dates + invoice payments. */
export async function syncJobStatus(jobId: string, companyId: string) {
  const job = await prisma.job.findFirst({
    where: { id: jobId, companyId },
    include: { invoices: { select: { total: true, amountPaid: true, status: true } } },
  });
  if (!job) return null;
  // Leave manually cancelled / on-hold alone
  if (job.status === "CANCELLED" || job.status === "ON_HOLD") return job.status;

  const next = resolveJobStatus({
    startDate: job.startDate,
    endDate: job.endDate,
    paymentsComplete: jobPaymentsComplete(job.invoices),
  });
  if (next !== job.status) {
    await prisma.job.update({ where: { id: job.id }, data: { status: next } });
  }
  return next;
}

export async function syncCompanyJobStatuses(companyId: string) {
  const jobs = await prisma.job.findMany({
    where: {
      companyId,
      status: { notIn: ["CANCELLED", "ON_HOLD"] },
    },
    select: { id: true },
  });
  for (const j of jobs) {
    await syncJobStatus(j.id, companyId);
  }
}

async function requireInventoryManageAccess(companyId: string) {
  const access = await resolvePosRegisterAccess(companyId);
  if (!access.canManageInventory) {
    return { error: "Only POS register 1 can manage inventory" as const };
  }
  return { ok: true as const, storeId: access.storeId };
}

async function requireStockAdjustAccess(companyId: string) {
  const access = await resolvePosRegisterAccess(companyId);
  if (!access.canAdjustStock && !access.canManageInventory) {
    return { error: "Stock adjustments are not allowed from this register" as const };
  }
  return { ok: true as const, storeId: access.storeId };
}

async function resolvePosRegisterAccess(companyId: string) {
  const { ensureStoresForCompany } = await import("@/lib/store");
  const stores = await ensureStoresForCompany(companyId);
  const { readActiveRegisterIdFromCookies, readActiveStoreIdFromCookies } =
    await import("@/lib/register-access-server");
  const cookieStoreId = await readActiveStoreIdFromCookies();
  const activeStore = stores.find((s) => s.id === cookieStoreId) || stores[0] || null;

  const registers = await prisma.posRegister.findMany({
    where: {
      companyId,
      ...(activeStore ? { storeId: activeStore.id } : {}),
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  const { resolveRegisterAccess } = await import("@/lib/register-access");
  const access = resolveRegisterAccess(registers, await readActiveRegisterIdFromCookies());
  return { ...access, storeId: activeStore?.id ?? null };
}

type StockMovementInput = {
  type: string;
  quantity: number;
  unitCost: number;
  reference?: string | null;
  notes?: string | null;
};

/** Apply stock delta to a product, updating per-option qty when variables exist. */
async function applyProductStockDelta(
  productId: string,
  quantityDelta: number,
  opts?: {
    variantLabel?: string | null;
    movement?: StockMovementInput;
  },
) {
  const product = await prisma.product.findFirst({
    where: { id: productId },
    include: { variables: { orderBy: { sortOrder: "asc" } } },
  });
  if (!product || !product.trackStock || product.isService) {
    return { stockQty: product?.stockQty ?? 0, variables: null as ProductVariableDef[] | null };
  }

  const variables: ProductVariableDef[] = product.variables.map((v) => ({
    name: v.name,
    options: parseVariableOptions(v.options),
  }));
  const tracksOptions = hasOptionStock(variables);
  const variantLabel = String(opts?.variantLabel || "").trim();

  let nextVariables: ProductVariableDef[] | null = null;
  let nextQty = product.stockQty;

  await prisma.$transaction(async (tx) => {
    if (opts?.movement) {
      await tx.stockMovement.create({
        data: {
          productId,
          type: opts.movement.type,
          quantity: opts.movement.quantity,
          unitCost: opts.movement.unitCost,
          reference: opts.movement.reference ?? null,
          notes: opts.movement.notes ?? null,
        },
      });
    }

    if (tracksOptions) {
      const fallbackLabel =
        variables[0]?.options.length === 1
          ? `${variables[0]!.name}: ${variables[0]!.options[0]!.label}`
          : "";
      const labelToUse = variantLabel || fallbackLabel;
      const hit = labelToUse ? findOptionForVariantLabel(variables, labelToUse) : null;

      if (hit) {
        // Only the matched variant row changes — never other options.
        nextVariables = variables.map((v, vi) => ({
          name: v.name,
          options: v.options.map((o, oi) => {
            if (vi !== hit.variableIndex || oi !== hit.optionIndex) return { ...o };
            return { ...o, qty: Math.max(0, o.qty + quantityDelta) };
          }),
        }));
        nextQty = sumOptionStock(nextVariables);

        for (const next of nextVariables) {
          const row = product.variables.find((v) => v.name === next.name);
          if (row) {
            await tx.productVariable.update({
              where: { id: row.id },
              data: { options: serializeVariableOptions(next.options) },
            });
          } else {
            await tx.productVariable.create({
              data: {
                productId,
                name: next.name,
                options: serializeVariableOptions(next.options),
                sortOrder: product.variables.length,
              },
            });
          }
        }

        await tx.product.update({
          where: { id: productId },
          data: { stockQty: nextQty },
        });
        return;
      }
    }

    nextQty = Math.max(0, product.stockQty + quantityDelta);
    await tx.product.update({
      where: { id: productId },
      data: { stockQty: nextQty },
    });
  });

  return { stockQty: nextQty, variables: nextVariables };
}

/** Attach a product category name to the active store's category list. */
async function ensureCategoryOnActiveStore(companyId: string, category: string) {
  const { ensureStoresForCompany } = await import("@/lib/store");
  const stores = await ensureStoresForCompany(companyId);
  const { readActiveStoreIdFromCookies } = await import("@/lib/register-access-server");
  const cookieStoreId = await readActiveStoreIdFromCookies();
  const storeId = stores.find((s) => s.id === cookieStoreId)?.id || stores[0]?.id;
  if (!storeId) return;

  const existingCat = await prisma.inventoryCategory.findFirst({
    where: { storeId, name: { equals: category, mode: "insensitive" } },
  });
  if (existingCat) return;

  const existingColors = await prisma.inventoryCategory.findMany({
    where: { storeId, color: { not: null } },
    select: { color: true },
  });
  await prisma.inventoryCategory
    .create({
      data: {
        companyId,
        storeId,
        name: category,
        color: nextCategoryColor(existingColors.map((c) => c.color!).filter(Boolean)),
      },
    })
    .catch(() => null);
}

function parseProductVariables(raw: string): ProductVariableDef[] {
  const rawVars = raw.trim();
  if (!rawVars) return [];
  try {
    const parsed = JSON.parse(rawVars) as {
      name?: string;
      options?: Array<string | Record<string, unknown>> | string;
    }[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((v) => {
        const name = String(v.name || "").trim();
        let options: VariableOption[] = [];
        if (Array.isArray(v.options)) {
          options = v.options
            .map((o) => coerceVariableOption(o))
            .filter((o): o is VariableOption => Boolean(o));
        } else {
          options = String(v.options || "")
            .split(",")
            .map((o) => o.trim())
            .filter(Boolean)
            .map((label) => coerceVariableOption(label))
            .filter((o): o is VariableOption => Boolean(o));
        }
        return { name, options };
      })
      .filter((v) => v.name && v.options.length);
  } catch {
    return [];
  }
}

function mapProductResponse(product: {
  id: string;
  name: string;
  sku: string | null;
  category: string;
  unit: string;
  unitCost: number;
  unitPrice: number;
  variablePrice: boolean;
  stockQty: number;
  minStock: number;
  trackStock: boolean;
  isService: boolean;
  imageData?: string | null;
  variables: { name: string; options: string }[];
}) {
  const variables = product.variables.map((v) => ({
    name: v.name,
    options: parseVariableOptions(v.options),
  }));
  return {
    id: product.id,
    name: product.name,
    sku: product.sku,
    category: product.category,
    unit: product.unit,
    unitCost: product.unitCost,
    unitPrice: product.unitPrice,
    variablePrice: product.variablePrice,
    stockQty: product.stockQty,
    minStock: product.minStock,
    trackStock: product.trackStock,
    isService: product.isService,
    imageData: product.imageData ?? null,
    variables,
  };
}

export async function createCustomer(formData: FormData) {
  const { companyId } = await requireCompany();
  const name = String(formData.get("name") || "").trim();
  if (!name) throw new Error("Name is required");
  if (isOwnerDrawingsCustomer(name)) {
    throw new Error(`${MANAGER_OWNER_CUSTOMER_NAME} is a system payee and cannot be added as a customer`);
  }
  const residence = customerResidenceFromForm(formData);
  await prisma.customer.create({
    data: {
      companyId,
      name,
      email: String(formData.get("email") || "") || null,
      phone: String(formData.get("phone") || "") || null,
      address: String(formData.get("address") || "") || null,
      dateOfBirth: residence.dateOfBirth,
      country: residence.country,
      notes: String(formData.get("notes") || "") || null,
    },
  });
  revalidatePath("/customers");
  revalidatePath("/pos");
  revalidatePath("/");
}

export async function updateCustomer(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("customerId") || "").trim();
  if (!id) throw new Error("Missing customer");

  const existing = await prisma.customer.findFirst({ where: { id, companyId } });
  if (!existing) throw new Error("Customer not found");
  if (isOwnerDrawingsCustomer(existing.name)) {
    throw new Error(`${MANAGER_OWNER_CUSTOMER_NAME} is a system payee and cannot be edited`);
  }

  const name = String(formData.get("name") || "").trim();
  if (!name) throw new Error("Name is required");
  if (isOwnerDrawingsCustomer(name)) {
    throw new Error(`${MANAGER_OWNER_CUSTOMER_NAME} is a system payee and cannot be used as a customer name`);
  }

  const residence = customerResidenceFromForm(formData);
  await prisma.customer.update({
    where: { id },
    data: {
      name,
      email: String(formData.get("email") || "") || null,
      phone: String(formData.get("phone") || "") || null,
      address: String(formData.get("address") || "") || null,
      dateOfBirth: residence.dateOfBirth,
      country: residence.country,
      notes: String(formData.get("notes") || "") || null,
    },
  });

  revalidatePath("/customers");
  revalidatePath(`/customers/${id}`);
  revalidatePath("/pos");
  revalidatePath("/");
}

export async function deleteCustomer(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("customerId") || "").trim();
  if (!id) return { error: "Missing customer" };

  const customer = await prisma.customer.findFirst({
    where: { id, companyId },
    include: {
      _count: {
        select: {
          quotations: true,
          jobs: true,
          invoices: true,
          payments: true,
        },
      },
    },
  });
  if (!customer) return { error: "Customer not found" };
  if (isOwnerDrawingsCustomer(customer.name)) {
    return { error: `${MANAGER_OWNER_CUSTOMER_NAME} is a system payee and cannot be deleted` };
  }

  const blockers: string[] = [];
  if (customer._count.quotations) blockers.push(`${customer._count.quotations} quotation(s)`);
  if (customer._count.jobs) blockers.push(`${customer._count.jobs} job(s)`);
  if (customer._count.invoices) blockers.push(`${customer._count.invoices} invoice(s)`);
  if (customer._count.payments) blockers.push(`${customer._count.payments} payment(s)`);
  if (blockers.length) {
    return {
      error: `Cannot delete “${customer.name}” while linked to ${blockers.join(", ")}. Remove those records first.`,
    };
  }

  await prisma.$transaction([
    prisma.sale.updateMany({ where: { customerId: id, companyId }, data: { customerId: null } }),
    prisma.expense.updateMany({ where: { customerId: id, companyId }, data: { customerId: null } }),
    prisma.customer.delete({ where: { id } }),
  ]);

  revalidatePath("/customers");
  revalidatePath("/pos");
  revalidatePath("/");
  return { ok: true as const, id };
}

export async function createSupplier(formData: FormData) {
  const { companyId } = await requireCompany();
  const name = String(formData.get("name") || "").trim();
  if (!name) throw new Error("Enter a supplier name");
  await prisma.supplier.create({
    data: {
      companyId,
      name,
      address: String(formData.get("address") || "").trim() || null,
      phone: String(formData.get("contact") || formData.get("phone") || "").trim() || null,
      email: String(formData.get("email") || "").trim() || null,
      salesRep: String(formData.get("salesRep") || "").trim() || null,
      notes: String(formData.get("notes") || "").trim() || null,
    },
  });
  revalidatePath("/suppliers");
}

export async function deleteSupplier(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("supplierId") || "").trim();
  if (!id) throw new Error("Missing supplier");

  const supplier = await prisma.supplier.findFirst({ where: { id, companyId } });
  if (!supplier) throw new Error("Supplier not found");

  await prisma.$transaction([
    prisma.product.updateMany({ where: { supplierId: id, companyId }, data: { supplierId: null } }),
    prisma.expense.updateMany({ where: { supplierId: id, companyId }, data: { supplierId: null } }),
    prisma.supplier.delete({ where: { id } }),
  ]);

  revalidatePath("/suppliers");
  revalidatePath("/inventory");
  revalidatePath("/payments");
  revalidatePath("/quotations");
}

export async function createSupplierItem(formData: FormData) {
  const { companyId } = await requireCompany();
  const supplierId = String(formData.get("supplierId") || "").trim();
  if (!supplierId) throw new Error("Missing supplier");
  const supplier = await prisma.supplier.findFirst({ where: { id: supplierId, companyId } });
  if (!supplier) throw new Error("Supplier not found");

  const name = String(formData.get("name") || "").trim();
  if (!name) throw new Error("Enter an item name");
  const unit = String(formData.get("unit") || "each").trim() || "each";
  const supplyType = String(formData.get("supplyType") || "MATERIAL").trim() || "MATERIAL";

  await prisma.supplierItem.create({
    data: {
      companyId,
      supplierId,
      name,
      supplyType,
      unit,
      unitCost: dollarsToCents(formData.get("unitCost")),
      notes: String(formData.get("notes") || "").trim() || null,
    },
  });
  revalidatePath("/suppliers");
  revalidatePath(`/suppliers/${supplierId}`);
  revalidatePath("/quotations");
}

export async function updateSupplierItem(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  const row = await prisma.supplierItem.findFirst({ where: { id, companyId } });
  if (!row) throw new Error("Supply item not found");

  const name = String(formData.get("name") || "").trim() || row.name;
  const unit = String(formData.get("unit") || "").trim() || row.unit;
  const supplyType = String(formData.get("supplyType") || "").trim() || row.supplyType;

  await prisma.supplierItem.update({
    where: { id },
    data: {
      name,
      supplyType,
      unit,
      unitCost: dollarsToCents(formData.get("unitCost")),
      notes: String(formData.get("notes") || "").trim() || null,
    },
  });
  revalidatePath("/suppliers");
  revalidatePath(`/suppliers/${row.supplierId}`);
  revalidatePath("/quotations");
}

export async function deleteSupplierItem(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  const supplierId = String(formData.get("supplierId") || "").trim();
  const row = await prisma.supplierItem.findFirst({ where: { id, companyId } });
  if (!row) throw new Error("Item not found");
  await prisma.supplierItem.delete({ where: { id } });
  revalidatePath("/suppliers");
  if (supplierId) revalidatePath(`/suppliers/${supplierId}`);
  revalidatePath(`/suppliers/${row.supplierId}`);
  revalidatePath("/quotations");
}

export async function createSupplierPurchase(formData: FormData) {
  const { companyId } = await requireCompany();
  const supplierId = String(formData.get("supplierId") || "").trim();
  if (!supplierId) throw new Error("Missing supplier");
  const supplier = await prisma.supplier.findFirst({ where: { id: supplierId, companyId } });
  if (!supplier) throw new Error("Supplier not found");

  const supplierItemId = String(formData.get("supplierItemId") || "").trim() || null;
  let name = String(formData.get("name") || "").trim();
  let unit = String(formData.get("unit") || "each").trim() || "each";
  let unitCost = dollarsToCents(formData.get("unitCost"));

  if (supplierItemId) {
    const catalog = await prisma.supplierItem.findFirst({
      where: { id: supplierItemId, companyId, supplierId },
    });
    if (!catalog) throw new Error("Supply item not found");
    if (!name) name = catalog.name;
    if (!String(formData.get("unit") || "").trim()) unit = catalog.unit;
    if (!String(formData.get("unitCost") || "").trim()) unitCost = catalog.unitCost;
  }
  if (!name) throw new Error("Enter what you bought");

  const quantity = Math.max(0.001, Number(formData.get("quantity") || 1) || 1);
  const totalOverride = String(formData.get("totalCost") || "").trim();
  const totalCost = totalOverride
    ? dollarsToCents(formData.get("totalCost"))
    : Math.round(unitCost * quantity);

  const purchasedAtRaw = String(formData.get("purchasedAt") || "").trim();
  const purchasedAt = purchasedAtRaw ? parseFormDateOrNow(purchasedAtRaw) : new Date();

  await prisma.supplierPurchase.create({
    data: {
      companyId,
      supplierId,
      supplierItemId,
      name,
      unit,
      quantity,
      unitCost,
      totalCost,
      purchasedAt: Number.isNaN(purchasedAt.getTime()) ? new Date() : purchasedAt,
      notes: String(formData.get("notes") || "").trim() || null,
    },
  });
  revalidatePath("/suppliers");
  revalidatePath(`/suppliers/${supplierId}`);
}

export async function deleteSupplierPurchase(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  const row = await prisma.supplierPurchase.findFirst({ where: { id, companyId } });
  if (!row) throw new Error("Purchase not found");
  await prisma.supplierPurchase.delete({ where: { id } });
  revalidatePath("/suppliers");
  revalidatePath(`/suppliers/${row.supplierId}`);
}

export async function createProduct(formData: FormData) {
  const { companyId } = await requireCompany();
  const access = await requireInventoryManageAccess(companyId);
  if ("error" in access) throw new Error(access.error);
  const trackStock = formData.get("trackStock") === "on";
  const isService = formData.get("isService") === "on";
  const opening = Number(formData.get("stockQty") || 0);
  const category = String(formData.get("category") || "General").trim() || "General";
  const unitPriceCents = dollarsToCents(formData.get("unitPrice"));
  const variablePrice =
    formData.get("variablePrice") === "on" || (!isService && unitPriceCents <= 0);

  // Keep active store category list in sync with free-text / dropdown choices
  await ensureCategoryOnActiveStore(companyId, category);

  let imageData: string | null | undefined;
  try {
    imageData = await productImageFromForm(formData);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not upload photo" };
  }

  const rawVariables = parseProductVariables(String(formData.get("variablesJson") || ""));
  const manualSku = String(formData.get("sku") || "").trim();
  const sku = manualSku || (await nextSku(companyId));
  const usedSkus = await usedInventorySkus(companyId);
  const variables = assignOptionSkus(sku, rawVariables, usedSkus);
  const optionStockTotal = hasOptionStock(variables) ? sumOptionStock(variables) : null;
  const resolvedOpening =
    isService ? 0 : optionStockTotal != null ? optionStockTotal : opening;

  const product = await prisma.product.create({
    data: {
      companyId,
      name: String(formData.get("name") || "").trim(),
      sku,
      category,
      unit: String(formData.get("unit") || "each"),
      unitCost: dollarsToCents(formData.get("unitCost")),
      unitPrice: variablePrice ? 0 : unitPriceCents,
      variablePrice,
      minStock: Number(formData.get("minStock") || 0),
      stockQty: resolvedOpening,
      trackStock: isService ? false : trackStock,
      isService,
      ...(imageData !== undefined ? { imageData } : {}),
      variables: {
        create: variables.map((v, i) => ({
          name: v.name,
          options: serializeVariableOptions(v.options),
          sortOrder: i,
        })),
      },
    },
    include: { variables: true },
  });

  for (const v of variables) {
    await prisma.variableNameCatalog
      .upsert({
        where: { companyId_name: { companyId, name: v.name } },
        create: { companyId, name: v.name },
        update: {},
      })
      .catch(() => null);
  }

  if (!isService && resolvedOpening !== 0) {
    await prisma.stockMovement.create({
      data: {
        productId: product.id,
        type: "OPENING",
        quantity: resolvedOpening,
        unitCost: effectiveProductUnitCost(product, variables),
        notes:
          optionStockTotal != null
            ? "Opening stock (sum of variable options)"
            : "Opening stock",
      },
    });
  }

  revalidatePath("/inventory");
  revalidatePath("/pos");
  revalidatePath("/reports");
  revalidatePath("/");

  return mapProductResponse(product);
}

export async function updateProduct(formData: FormData) {
  const { companyId } = await requireCompany();
  const access = await requireInventoryManageAccess(companyId);
  if ("error" in access) return { error: access.error };

  const id = String(formData.get("productId") || "").trim();
  if (!id) return { error: "Missing product" };

  const existing = await prisma.product.findFirst({
    where: { id, companyId },
    include: { variables: true },
  });
  if (!existing) return { error: "Item not found" };

  const trackStock = formData.get("trackStock") === "on";
  const isService = formData.get("isService") === "on";
  const category = String(formData.get("category") || "General").trim() || "General";
  const unitPriceCents = dollarsToCents(formData.get("unitPrice"));
  const variablePrice =
    formData.get("variablePrice") === "on" || (!isService && unitPriceCents <= 0);

  await ensureCategoryOnActiveStore(companyId, category);

  let imageData: string | null | undefined;
  try {
    imageData = await productImageFromForm(formData);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not upload photo" };
  }

  const rawVariables = parseProductVariables(String(formData.get("variablesJson") || ""));
  const sku = String(formData.get("sku") || "").trim() || existing.sku || (await nextSku(companyId));
  const usedSkus = await usedInventorySkus(companyId, id);
  const variables = assignOptionSkus(sku, rawVariables, usedSkus);
  const optionStockTotal = hasOptionStock(variables) ? sumOptionStock(variables) : null;
  const nextStockQty = isService
    ? 0
    : optionStockTotal != null
      ? optionStockTotal
      : existing.stockQty;

  const product = await prisma.$transaction(async (tx) => {
    await tx.productVariable.deleteMany({ where: { productId: id } });

    const updated = await tx.product.update({
      where: { id },
      data: {
        name: String(formData.get("name") || "").trim(),
        sku,
        category,
        unit: String(formData.get("unit") || "each"),
        unitCost: dollarsToCents(formData.get("unitCost")),
        unitPrice: variablePrice ? 0 : unitPriceCents,
        variablePrice,
        minStock: Number(formData.get("minStock") || 0),
        trackStock: isService ? false : trackStock,
        isService,
        stockQty: nextStockQty,
        ...(imageData !== undefined ? { imageData } : {}),
        variables: {
          create: variables.map((v, i) => ({
            name: v.name,
            options: serializeVariableOptions(v.options),
            sortOrder: i,
          })),
        },
      },
      include: { variables: true },
    });

    return updated;
  });

  if (
    !isService &&
    optionStockTotal != null &&
    optionStockTotal !== existing.stockQty
  ) {
    const delta = optionStockTotal - existing.stockQty;
    if (delta !== 0) {
      await prisma.stockMovement.create({
        data: {
          productId: id,
          type: "ADJUSTMENT",
          quantity: delta,
          unitCost: existing.unitCost,
          notes: "Stock synced from variable option quantities",
        },
      });
    }
  }

  for (const v of variables) {
    await prisma.variableNameCatalog
      .upsert({
        where: { companyId_name: { companyId, name: v.name } },
        create: { companyId, name: v.name },
        update: {},
      })
      .catch(() => null);
  }

  revalidatePath("/inventory");
  revalidatePath("/pos");
  revalidatePath("/reports");
  revalidatePath("/");

  return mapProductResponse(product);
}

export async function importInventoryFromExcel(formData: FormData) {
  const { companyId } = await requireCompany();
  const access = await requireInventoryManageAccess(companyId);
  if ("error" in access) return { error: access.error };

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Choose an Excel or CSV file to upload" };
  }
  if (file.size > 4 * 1024 * 1024) {
    return { error: "Inventory file must be 4MB or smaller" };
  }

  const { parseInventoryWorkbook } = await import("@/lib/inventory-import");
  let rows;
  try {
    rows = parseInventoryWorkbook(new Uint8Array(await file.arrayBuffer()), file.name);
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not read the spreadsheet" };
  }
  if (!rows.length) return { error: "No inventory rows found in the file" };

  const existing = await prisma.product.findMany({
    where: { companyId },
    include: { variables: { orderBy: { sortOrder: "asc" } } },
  });
  const bySku = new Map<string, (typeof existing)[number]>();
  const byName = new Map<string, (typeof existing)[number][]>();
  for (const p of existing) {
    if (p.sku) bySku.set(p.sku.toUpperCase(), p);
    for (const v of p.variables) {
      for (const o of parseVariableOptions(v.options)) {
        if (o.sku) bySku.set(o.sku.toUpperCase(), p);
      }
    }
    const key = p.name.trim().toLowerCase();
    const list = byName.get(key) || [];
    list.push(p);
    byName.set(key, list);
  }

  const usedSkus = await usedInventorySkus(companyId);
  let created = 0;
  let updated = 0;
  const errors: string[] = [];

  for (const row of rows) {
    try {
      const match =
        (row.sku && bySku.get(row.sku.toUpperCase())) ||
        (byName.get(row.name.trim().toLowerCase())?.length === 1
          ? byName.get(row.name.trim().toLowerCase())![0]
          : undefined);

      await ensureCategoryOnActiveStore(companyId, row.category);
      const sku =
        row.sku || match?.sku || (await nextSku(companyId));
      const variables = assignOptionSkus(sku, row.variables, usedSkus);
      const optionStockTotal = hasOptionStock(variables) ? sumOptionStock(variables) : null;
      const isService = row.isService;
      const variablePrice =
        row.variablePrice || (!isService && row.unitPriceCents <= 0);
      const nextStock = isService
        ? 0
        : optionStockTotal != null
          ? optionStockTotal
          : row.stockQty;

      if (!match) {
        const product = await prisma.product.create({
          data: {
            companyId,
            name: row.name,
            sku,
            category: row.category,
            unit: row.unit,
            unitCost: row.unitCostCents,
            unitPrice: variablePrice ? 0 : row.unitPriceCents,
            variablePrice,
            minStock: row.minStock,
            stockQty: nextStock,
            trackStock: isService ? false : row.trackStock,
            isService,
            variables: {
              create: variables.map((v, i) => ({
                name: v.name,
                options: serializeVariableOptions(v.options),
                sortOrder: i,
              })),
            },
          },
          include: { variables: true },
        });
        if (!isService && nextStock !== 0) {
          await prisma.stockMovement.create({
            data: {
              productId: product.id,
              type: "OPENING",
              quantity: nextStock,
              unitCost: effectiveProductUnitCost(product, variables),
              notes: "Opening stock (Excel import)",
            },
          });
        }
        bySku.set(sku.toUpperCase(), product);
        const nameList = byName.get(row.name.trim().toLowerCase()) || [];
        nameList.push(product);
        byName.set(row.name.trim().toLowerCase(), nameList);
        created += 1;
      } else {
        const prevStock = match.stockQty;
        const product = await prisma.$transaction(async (tx) => {
          await tx.productVariable.deleteMany({ where: { productId: match.id } });
          return tx.product.update({
            where: { id: match.id },
            data: {
              name: row.name,
              sku,
              category: row.category,
              unit: row.unit,
              unitCost: row.unitCostCents,
              unitPrice: variablePrice ? 0 : row.unitPriceCents,
              variablePrice,
              minStock: row.minStock,
              trackStock: isService ? false : row.trackStock,
              isService,
              stockQty: nextStock,
              variables: {
                create: variables.map((v, i) => ({
                  name: v.name,
                  options: serializeVariableOptions(v.options),
                  sortOrder: i,
                })),
              },
            },
            include: { variables: true },
          });
        });
        const delta = nextStock - prevStock;
        if (!isService && delta !== 0) {
          await prisma.stockMovement.create({
            data: {
              productId: match.id,
              type: "ADJUSTMENT",
              quantity: delta,
              unitCost: row.unitCostCents || match.unitCost,
              notes: "Stock updated from Excel import",
            },
          });
        }
        bySku.set(sku.toUpperCase(), product);
        updated += 1;
      }

      for (const v of variables) {
        await prisma.variableNameCatalog
          .upsert({
            where: { companyId_name: { companyId, name: v.name } },
            create: { companyId, name: v.name },
            update: {},
          })
          .catch(() => null);
      }
    } catch (err) {
      errors.push(`${row.name}: ${err instanceof Error ? err.message : "Could not save"}`);
    }
  }

  revalidatePath("/inventory");
  revalidatePath("/pos");
  revalidatePath("/reports");
  revalidatePath("/");

  return { created, updated, errors };
}

export async function adjustProductStock(formData: FormData) {
  const { companyId } = await requireCompany();
  const access = await requireStockAdjustAccess(companyId);
  if ("error" in access) return { error: access.error };

  const id = String(formData.get("productId") || "").trim();
  const quantity = Number(formData.get("quantity") || 0);
  const notes = String(formData.get("notes") || "").trim() || null;
  const optionLabel = String(formData.get("optionLabel") || "").trim();

  if (!id) return { error: "Missing product" };
  if (!Number.isFinite(quantity) || quantity === 0) {
    return { error: "Enter a quantity to add or remove" };
  }

  const product = await prisma.product.findFirst({
    where: { id, companyId },
    include: { variables: { orderBy: { sortOrder: "asc" } } },
  });
  if (!product) return { error: "Item not found" };
  if (product.isService) return { error: "Services do not track stock" };
  if (!product.trackStock) return { error: "This item does not track stock" };

  const variables: ProductVariableDef[] = product.variables.map((v) => ({
    name: v.name,
    options: parseVariableOptions(v.options),
  }));
  const tracksOptions = hasOptionStock(variables);

  if (tracksOptions && !optionLabel) {
    return { error: "Choose which option (e.g. colour) to adjust" };
  }

  let nextVariables = variables;
  let nextQty = product.stockQty + quantity;

  if (tracksOptions) {
    const variantLabel =
      variables.length === 1
        ? `${variables[0]!.name}: ${optionLabel}`
        : optionLabel.includes(":")
          ? optionLabel
          : `${variables[0]!.name}: ${optionLabel}`;
    const hit = findOptionForVariantLabel(variables, variantLabel);
    if (!hit) return { error: "Selected option was not found on this item" };
    if (hit.option.qty + quantity < 0) {
      return {
        error: `Cannot reduce ${hit.option.label} below zero (current: ${hit.option.qty})`,
      };
    }
    const applied = applyOptionQtyDelta(variables, variantLabel, quantity);
    if (!applied) return { error: "Could not update option stock" };
    nextVariables = applied;
    nextQty = sumOptionStock(applied);
  } else if (nextQty < 0) {
    return { error: `Cannot reduce below zero (current: ${product.stockQty})` };
  }

  const unitCost =
    formData.get("unitCost") != null && String(formData.get("unitCost")).trim() !== ""
      ? dollarsToCents(formData.get("unitCost"))
      : tracksOptions && optionLabel
        ? resolveSaleUnitCost(
            product,
            variables,
            variables.length === 1
              ? `${variables[0]!.name}: ${optionLabel}`
              : optionLabel.includes(":")
                ? optionLabel
                : `${variables[0]!.name}: ${optionLabel}`,
          )
        : product.unitCost;

  const movementType = quantity > 0 ? "PURCHASE" : "ADJUSTMENT";
  const defaultNotes = quantity > 0 ? "Stock received" : "Stock adjustment";
  const optionNote = optionLabel ? ` (${optionLabel})` : "";

  await prisma.$transaction(async (tx) => {
    await tx.stockMovement.create({
      data: {
        productId: id,
        type: movementType,
        quantity,
        unitCost,
        notes: (notes || defaultNotes) + optionNote,
      },
    });
    await tx.product.update({
      where: { id },
      data: {
        stockQty: nextQty,
        unitCost: quantity > 0 ? unitCost : product.unitCost,
      },
    });
    if (tracksOptions) {
      for (const next of nextVariables) {
        const row = product.variables.find((v) => v.name === next.name);
        if (row) {
          await tx.productVariable.update({
            where: { id: row.id },
            data: { options: serializeVariableOptions(next.options) },
          });
        } else {
          await tx.productVariable.create({
            data: {
              productId: id,
              name: next.name,
              options: serializeVariableOptions(next.options),
              sortOrder: product.variables.length,
            },
          });
        }
      }
    }
  });

  revalidatePath("/inventory");
  revalidatePath("/pos");
  revalidatePath("/reports");
  revalidatePath("/");

  return {
    ok: true as const,
    id,
    stockQty: nextQty,
    variables: nextVariables,
  };
}

export async function deleteProduct(productId: string) {
  const { companyId } = await requireCompany();
  const access = await requireInventoryManageAccess(companyId);
  if ("error" in access) return { error: access.error };
  const id = String(productId || "").trim();
  if (!id) return { error: "Missing product" };

  const product = await prisma.product.findFirst({ where: { id, companyId } });
  if (!product) return { error: "Item not found" };

  await prisma.$transaction([
    prisma.stockMovement.deleteMany({ where: { productId: id } }),
    prisma.saleLine.updateMany({ where: { productId: id }, data: { productId: null } }),
    prisma.invoiceLine.updateMany({ where: { productId: id }, data: { productId: null } }),
    prisma.quotationLine.updateMany({ where: { productId: id }, data: { productId: null } }),
    prisma.jobMaterial.updateMany({ where: { productId: id }, data: { productId: null } }),
    prisma.product.delete({ where: { id } }),
  ]);

  revalidatePath("/inventory");
  revalidatePath("/pos");
  revalidatePath("/");

  return { ok: true as const, id };
}

export async function createEmployee(formData: FormData) {
  const { companyId } = await requireCompany();
  const profile = employeeProfileFromForm(formData);
  if (!profile.firstName || !profile.lastName) {
    throw new Error("First and last name are required");
  }

  await prisma.employee.create({
    data: {
      companyId,
      ...profile,
    },
  });
  revalidatePath("/employees");
}

export async function updateEmployee(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  if (!id) throw new Error("Missing employee");

  const existing = await prisma.employee.findFirst({
    where: { id, companyId },
  });
  if (!existing) throw new Error("Employee not found");

  const profile = employeeProfileFromForm(formData);
  if (!profile.firstName || !profile.lastName) {
    if (!isSystemEmployee(existing)) {
      throw new Error("First and last name are required");
    }
  }

  await prisma.employee.update({
    where: { id },
    data: {
      ...profile,
      firstName: profile.firstName || existing.firstName,
      lastName: isSystemEmployee(existing) ? "" : profile.lastName,
      role: isSystemEmployee(existing) ? existing.role : profile.role,
      active: formData.get("active") === "on",
    },
  });

  revalidatePath("/employees");
  revalidatePath(`/employees/${id}`);
}

const EXPENSE_PAYMENT_NOTE = "Expense —";

function optionalId(value: FormDataEntryValue | null): string | null {
  const s = String(value || "").trim();
  return s || null;
}

export async function createExpense(formData: FormData) {
  const { companyId, user } = await requireCompany();
  const jobId = optionalId(formData.get("jobId"));
  const supplierId = optionalId(formData.get("supplierId"));
  const amount = dollarsToCents(formData.get("amount"));
  if (amount <= 0) throw new Error("Amount must be greater than zero");

  const category = String(formData.get("category") || "Other").trim() || "Other";
  const description = String(formData.get("description") || "").trim() || null;
  const date = parseFormDateOrNow(formData.get("date"));
  const paid = String(formData.get("paid") || "on") !== "off";
  const paymentMethod = paid
    ? String(formData.get("paymentMethod") || "CASH").trim() || "CASH"
    : "UNPAID";

  if (jobId) {
    const job = await prisma.job.findFirst({ where: { id: jobId, companyId } });
    if (!job) throw new Error("Job not found");
  }
  if (supplierId) {
    const supplier = await prisma.supplier.findFirst({ where: { id: supplierId, companyId } });
    if (!supplier) throw new Error("Supplier not found");
  }

  let receiptData: string | null | undefined;
  try {
    receiptData = await receiptFromForm(formData);
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : "Could not upload receipt");
  }

  let createdExpenseId = "";
  await prisma.$transaction(async (tx) => {
    let paymentId: string | null = null;
    if (paid) {
      const payment = await tx.payment.create({
        data: {
          companyId,
          kind: PAYMENT_KIND_OPERATIONAL,
          supplierId,
          amount,
          method: paymentMethod,
          paidAt: date,
          notes: `${EXPENSE_PAYMENT_NOTE} ${description || category}`,
          reference: category,
        },
      });
      paymentId = payment.id;
    }

    const expense = await tx.expense.create({
      data: {
        companyId,
        category,
        description,
        amount,
        date,
        paymentMethod,
        jobId,
        supplierId,
        paid,
        paymentId,
        ...(receiptData !== undefined ? { receiptData } : {}),
      },
    });
    createdExpenseId = expense.id;
  });

  if (createdExpenseId) {
    await postExpenseToLedger(createdExpenseId, user.id);
  }

  revalidatePath("/payments");
  revalidatePath("/payables");
  revalidatePath("/financial-reports");
  revalidatePath("/jobs");
  if (jobId) revalidatePath(`/jobs/${jobId}`);
  revalidatePath("/");
}

export async function updateExpense(formData: FormData) {
  const { companyId, user } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  if (!id) throw new Error("Missing expense");

  const existing = await prisma.expense.findFirst({
    where: { id, companyId },
    include: { payment: true },
  });
  if (!existing) throw new Error("Expense not found");

  const amount = dollarsToCents(formData.get("amount"));
  if (amount <= 0) throw new Error("Amount must be greater than zero");

  const category = String(formData.get("category") || existing.category).trim() || "Other";
  const description = String(formData.get("description") || "").trim() || null;
  const jobId = optionalId(formData.get("jobId"));
  const supplierId = optionalId(formData.get("supplierId"));
  const dateRaw = String(formData.get("date") || "").trim();
  const date = dateRaw ? parseFormDate(dateRaw) : existing.date;
  if (!date || Number.isNaN(date.getTime())) throw new Error("Invalid date");

  const linkedPayment = existing.payment;
  const linkedFromPayment =
    Boolean(linkedPayment) &&
    !String(linkedPayment?.notes || "").startsWith(EXPENSE_PAYMENT_NOTE);

  let paid = String(formData.get("paid") || (existing.paid ? "on" : "off")) !== "off";
  if (linkedFromPayment) paid = true;

  const paymentMethod = paid
    ? String(formData.get("paymentMethod") || existing.paymentMethod || "CASH").trim() || "CASH"
    : "UNPAID";

  if (jobId) {
    const job = await prisma.job.findFirst({ where: { id: jobId, companyId } });
    if (!job) throw new Error("Job not found");
  }
  if (supplierId) {
    const supplier = await prisma.supplier.findFirst({ where: { id: supplierId, companyId } });
    if (!supplier) throw new Error("Supplier not found");
  }

  let receiptData: string | null | undefined;
  try {
    receiptData = await receiptFromForm(formData);
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : "Could not upload receipt");
  }

  await prisma.$transaction(async (tx) => {
    let paymentId = existing.paymentId;

    if (paid && !paymentId) {
      const payment = await tx.payment.create({
        data: {
          companyId,
          kind: PAYMENT_KIND_OPERATIONAL,
          supplierId,
          amount,
          method: paymentMethod,
          paidAt: date,
          notes: `${EXPENSE_PAYMENT_NOTE} ${description || category}`,
          reference: category,
        },
      });
      paymentId = payment.id;
    } else if (paid && paymentId) {
      await tx.payment.update({
        where: { id: paymentId },
        data: {
          amount,
          method: paymentMethod === "UNPAID" ? linkedPayment?.method || "CASH" : paymentMethod,
          paidAt: date,
          supplierId,
          notes: linkedFromPayment
            ? linkedPayment?.notes
            : `${EXPENSE_PAYMENT_NOTE} ${description || category}`,
          reference: linkedFromPayment ? linkedPayment?.reference : category,
        },
      });
    } else if (!paid && paymentId && !linkedFromPayment) {
      await tx.payment.delete({ where: { id: paymentId } });
      paymentId = null;
    }

    await tx.expense.update({
      where: { id },
      data: {
        category,
        description,
        amount,
        date,
        paymentMethod,
        jobId,
        supplierId,
        paid,
        paymentId,
        ...(receiptData !== undefined ? { receiptData } : {}),
      },
    });
  });

  await postExpenseToLedger(id, user.id);

  revalidatePath("/payments");
  revalidatePath("/payables");
  revalidatePath("/financial-reports");
  if (existing.jobId) revalidatePath(`/jobs/${existing.jobId}`);
  if (jobId) revalidatePath(`/jobs/${jobId}`);
  revalidatePath("/jobs");
  revalidatePath("/");
}

export async function deleteExpense(formData: FormData) {
  const { companyId, user } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  if (!id) throw new Error("Missing expense");

  const existing = await prisma.expense.findFirst({ where: { id, companyId } });
  if (!existing) throw new Error("Expense not found");

  const linked = existing.paymentId
    ? await prisma.payment.findFirst({
        where: { id: existing.paymentId },
        select: { id: true, notes: true },
      })
    : null;

  await voidJournal({
    companyId,
    sourceType: "expense",
    sourceId: id,
    actorUserId: user.id,
    date: existing.date,
  });

  await prisma.$transaction(async (tx) => {
    await tx.expense.delete({ where: { id } });
    if (linked && String(linked.notes || "").startsWith(EXPENSE_PAYMENT_NOTE)) {
      await tx.payment.delete({ where: { id: linked.id } });
    }
  });

  revalidatePath("/payments");
  revalidatePath("/payables");
  revalidatePath("/financial-reports");
  if (existing.jobId) revalidatePath(`/jobs/${existing.jobId}`);
  revalidatePath("/jobs");
  revalidatePath("/");
}

export async function addJobReceipt(formData: FormData) {
  const { companyId } = await requireCompany();
  const jobId = String(formData.get("jobId") || "").trim();
  if (!jobId) throw new Error("Missing job");

  const job = await prisma.job.findFirst({ where: { id: jobId, companyId } });
  if (!job) throw new Error("Job not found");

  let receiptData: string | null | undefined;
  try {
    receiptData = await receiptFromForm(formData);
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : "Could not upload receipt");
  }
  if (!receiptData) throw new Error("Choose a receipt file to upload");

  await prisma.jobReceipt.create({
    data: {
      jobId,
      receiptData,
      label: String(formData.get("label") || "").trim() || null,
    },
  });
  revalidatePath(`/jobs/${jobId}`);
}

export async function deleteJobReceipt(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  const row = await prisma.jobReceipt.findFirst({
    where: { id, job: { companyId } },
    include: { job: { select: { id: true } } },
  });
  if (!row) throw new Error("Receipt not found");
  await prisma.jobReceipt.delete({ where: { id } });
  revalidatePath(`/jobs/${row.job.id}`);
}

function parseQuotationExtraCosts(formData: FormData) {
  let extraCosts: { label: string; cost: number }[] = [];
  const rawExtras = String(formData.get("extraCostsJson") || "").trim();
  if (rawExtras) {
    try {
      const parsed = JSON.parse(rawExtras) as { name?: string; amount?: string | number }[];
      if (Array.isArray(parsed)) {
        extraCosts = parsed
          .map((e) => ({
            label: String(e.name || "").trim(),
            cost: dollarsToCents(e.amount as FormDataEntryValue),
          }))
          .filter((e) => e.label && e.cost > 0);
      }
    } catch {
      /* ignore bad JSON */
    }
  }
  return extraCosts;
}

function parseSupplyLinesFromForm(formData: FormData): string | null {
  const raw = String(formData.get("supplyLinesJson") || "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return raw;
  } catch {
    return null;
  }
}

async function buildQuotationPayload(formData: FormData, companyId: string) {
  const customerId = String(formData.get("customerId"));
  const customer = await prisma.customer.findFirst({ where: { id: customerId, companyId } });
  if (!customer) throw new Error("Customer not found");

  const labour = dollarsToCents(formData.get("labourCost"));
  const materials = dollarsToCents(formData.get("materialsCost"));
  const equipment = dollarsToCents(formData.get("equipmentCost"));
  const transport = dollarsToCents(formData.get("transportCost"));
  const fixedPrice = formData.get("fixedPrice") === "on";
  let markupPct = Number(formData.get("markupPct") || 25);
  if (!Number.isFinite(markupPct) || markupPct < 0) markupPct = 0;

  const extraCosts = parseQuotationExtraCosts(formData);
  const otherCost = extraCosts.reduce((s, e) => s + e.cost, 0);

  const { quotationSellTotal } = await import("@/lib/quotation-pricing");
  let total: number;
  if (fixedPrice) {
    markupPct = 0;
    const fixed = dollarsToCents(formData.get("fixedPriceAmount"));
    total = quotationSellTotal(labour, materials, equipment, transport, 0, true, fixed, extraCosts);
  } else {
    total = quotationSellTotal(
      labour,
      materials,
      equipment,
      transport,
      markupPct,
      false,
      undefined,
      extraCosts,
    );
  }

  return {
    customerId,
    title: String(formData.get("title") || "") || null,
    notes: String(formData.get("notes") || "") || null,
    labourCost: labour,
    materialsCost: materials,
    equipmentCost: equipment,
    transportCost: transport,
    otherCost,
    markupPct,
    fixedPrice,
    subtotal: total,
    total,
    extraCosts,
    supplyLinesJson: parseSupplyLinesFromForm(formData),
  };
}

export async function createQuotation(formData: FormData) {
  const { companyId } = await requireCompany();
  const payload = await buildQuotationPayload(formData, companyId);

  await prisma.quotation.create({
    data: {
      companyId,
      number: await nextNumber("Q", "quotation", companyId),
      customerId: payload.customerId,
      title: payload.title,
      notes: payload.notes,
      labourCost: payload.labourCost,
      materialsCost: payload.materialsCost,
      equipmentCost: payload.equipmentCost,
      transportCost: payload.transportCost,
      otherCost: payload.otherCost,
      markupPct: payload.markupPct,
      fixedPrice: payload.fixedPrice,
      subtotal: payload.subtotal,
      total: payload.total,
      supplyLinesJson: payload.supplyLinesJson,
      status: "DRAFT",
      lines: {
        create: payload.extraCosts.map((e) => ({
          description: e.label,
          category: "CUSTOM",
          quantity: 1,
          unitCost: e.cost,
          unitPrice: e.cost,
          lineTotal: e.cost,
        })),
      },
    },
  });

  revalidatePath("/quotations");
}

export async function updateQuotation(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("quotationId") || "").trim();
  if (!id) throw new Error("Missing quotation");

  const existing = await prisma.quotation.findFirst({
    where: { id, companyId },
    include: { lines: true },
  });
  if (!existing) throw new Error("Quotation not found");
  if (existing.status === "CONVERTED") {
    throw new Error("Converted quotations cannot be edited");
  }

  const payload = await buildQuotationPayload(formData, companyId);

  await prisma.$transaction([
    prisma.quotationLine.deleteMany({
      where: {
        quotationId: id,
        category: { in: ["CUSTOM", "OTHER"] },
      },
    }),
    prisma.quotation.update({
      where: { id },
      data: {
        customerId: payload.customerId,
        title: payload.title,
        notes: payload.notes,
        labourCost: payload.labourCost,
        materialsCost: payload.materialsCost,
        equipmentCost: payload.equipmentCost,
        transportCost: payload.transportCost,
        otherCost: payload.otherCost,
        markupPct: payload.markupPct,
        fixedPrice: payload.fixedPrice,
        subtotal: payload.subtotal,
        total: payload.total,
        supplyLinesJson: payload.supplyLinesJson,
        lines: {
          create: payload.extraCosts.map((e) => ({
            description: e.label,
            category: "CUSTOM",
            quantity: 1,
            unitCost: e.cost,
            unitPrice: e.cost,
            lineTotal: e.cost,
          })),
        },
      },
    }),
  ]);

  revalidatePath("/quotations");
  revalidatePath(`/quotations/${id}`);
  redirect(`/quotations/${id}`);
}

export async function deleteQuotation(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("quotationId") || "").trim();
  if (!id) throw new Error("Missing quotation");

  const quote = await prisma.quotation.findFirst({
    where: { id, companyId },
    include: { job: { select: { id: true } }, invoice: { select: { id: true } } },
  });
  if (!quote) throw new Error("Quotation not found");
  if (quote.status === "CONVERTED" || quote.job || quote.invoice) {
    throw new Error("Cannot delete a quotation that was converted to a job and invoice");
  }

  await prisma.quotation.delete({ where: { id } });
  revalidatePath("/quotations");
  redirect("/quotations");
}

export async function acceptAndConvertQuotation(quotationId: string) {
  const { companyId, user, company } = await requireCompany();
  const quote = await prisma.quotation.findFirst({
    where: { id: quotationId, companyId },
  });
  if (!quote) return { error: "Quotation not found" };

  if (quote.status === "CONVERTED") {
    return { error: "Already converted" };
  }

  const jobNumber = await nextNumber("JOB", "job", companyId);
  const invoiceNumber = await nextNumber("INV", "invoice", companyId);
  const conversionDate = new Date();

  const job = await prisma.job.create({
    data: {
      companyId,
      number: jobNumber,
      customerId: quote.customerId,
      quotationId: quote.id,
      title: quote.title || `Job from ${quote.number}`,
      status: "UPDATE_ENGAGEMENT_PERIOD",
      contractValue: quote.total,
      notes: quote.notes,
      materials: quote.materialsCost
        ? {
            create: {
              name: "Quoted materials",
              quantity: 1,
              unitCost: quote.materialsCost,
              totalCost: quote.materialsCost,
            },
          }
        : undefined,
    },
  });

  const quoteTax = salesTaxCents(company, quote.total);
  // Due date is set when the job engagement end date is chosen
  const invoice = await prisma.invoice.create({
    data: {
      companyId,
      number: invoiceNumber,
      customerId: quote.customerId,
      jobId: job.id,
      quotationId: quote.id,
      status: "SENT",
      dueDate: null,
      subtotal: quote.total,
      taxAmount: quoteTax,
      total: quote.total + quoteTax,
      lines: {
        create: [
          {
            description: quote.title || `Work per ${quote.number}`,
            quantity: 1,
            unitPrice: quote.total,
            lineTotal: quote.total,
          },
        ],
      },
    },
  });
  await postInvoiceIssueToLedger(invoice.id, user.id);

  if (quote.materialsCost > 0) {
    const tracked = await prisma.product.findFirst({
      where: { companyId, trackStock: true, isService: false },
    });
    if (tracked) {
      await prisma.stockMovement.create({
        data: {
          productId: tracked.id,
          type: "USAGE",
          quantity: -1,
          unitCost: tracked.unitCost,
          reference: job.number,
          notes: `Materials for ${job.number}`,
        },
      });
      await prisma.product.update({
        where: { id: tracked.id },
        data: { stockQty: { decrement: 1 } },
      });
    }
  }

  const supplyLines = parseSupplyLinesJson(quote.supplyLinesJson);
  const equipmentExpenseAmount = quotationEquipmentExpenseAmount(quote.equipmentCost, supplyLines);

  if (equipmentExpenseAmount > 0) {
    await prisma.expense.upsert({
      where: {
        sourceQuotationId_autoExpenseKind: {
          sourceQuotationId: quote.id,
          autoExpenseKind: "EQUIPMENT",
        },
      },
      create: {
        companyId,
        category: "Equipment",
        description: `Equipment for ${job.number} (from ${quote.number})`,
        amount: equipmentExpenseAmount,
        date: conversionDate,
        paymentMethod: "UNPAID",
        paid: false,
        jobId: job.id,
        sourceQuotationId: quote.id,
        autoExpenseKind: "EQUIPMENT",
      },
      update: {
        amount: equipmentExpenseAmount,
        description: `Equipment for ${job.number} (from ${quote.number})`,
        jobId: job.id,
        date: conversionDate,
        paid: false,
        paymentMethod: "UNPAID",
      },
    });
    const equipmentExpense = await prisma.expense.findFirst({
      where: { companyId, sourceQuotationId: quote.id, autoExpenseKind: "EQUIPMENT" },
      select: { id: true },
    });
    if (equipmentExpense) {
      await postExpenseToLedger(equipmentExpense.id, user.id);
    }
  }

  await prisma.quotation.update({
    where: { id: quote.id },
    data: { status: "CONVERTED" },
  });

  revalidatePath("/quotations");
  revalidatePath("/jobs");
  revalidatePath(`/jobs/${job.id}`);
  revalidatePath("/invoices");
  revalidatePath("/inventory");
  revalidatePath("/payments");
  revalidatePath("/");

  redirect(`/jobs/${job.id}`);
}

export async function updateJobEngagement(formData: FormData) {
  const { companyId } = await requireCompany();
  const jobId = String(formData.get("jobId") || "").trim();
  if (!jobId) return { error: "Missing job" };

  const job = await prisma.job.findFirst({ where: { id: jobId, companyId } });
  if (!job) return { error: "Job not found" };

  const startRaw = String(formData.get("startDate") || "").trim();
  const endRaw = String(formData.get("endDate") || "").trim();
  if (!startRaw || !endRaw) return { error: "Select both a start and end date" };

  const startDate = new Date(`${startRaw}T00:00:00`);
  const endDate = new Date(`${endRaw}T00:00:00`);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return { error: "Invalid dates" };
  }
  if (endDate < startDate) {
    return { error: "End date must be on or after the start date" };
  }

  await prisma.job.update({
    where: { id: jobId },
    data: { startDate, endDate },
  });

  // Keep linked invoice due dates aligned with the job engagement end date
  await prisma.invoice.updateMany({
    where: {
      jobId,
      companyId,
      status: { notIn: ["VOID", "CANCELLED"] },
    },
    data: { dueDate: endDate },
  });

  await syncJobStatus(jobId, companyId);

  revalidatePath("/jobs");
  revalidatePath(`/jobs/${jobId}`);
  revalidatePath(`/jobs/${jobId}/engagement`);
  revalidatePath("/invoices");
  revalidatePath("/");
  return { ok: true as const };
}

export async function createInvoice(formData: FormData) {
  const { companyId, user, company } = await requireCompany();
  const customerId = String(formData.get("customerId"));
  const jobId = String(formData.get("jobId") || "") || null;

  const customer = await prisma.customer.findFirst({ where: { id: customerId, companyId } });
  if (!customer) throw new Error("Customer not found");

  let due: Date | null = formData.get("dueDate")
    ? parseFormDate(formData.get("dueDate"))
    : null;

  if (jobId) {
    const job = await prisma.job.findFirst({ where: { id: jobId, companyId } });
    if (!job) throw new Error("Job not found");
    // Job invoices use the engagement end date as the due date when set
    if (job.endDate) due = job.endDate;
  }

  const subtotal = dollarsToCents(formData.get("total"));
  const taxAmount = salesTaxCents(company, subtotal);
  const total = subtotal + taxAmount;

  const invoice = await prisma.invoice.create({
    data: {
      companyId,
      number: await nextNumber("INV", "invoice", companyId),
      customerId,
      jobId,
      status: "SENT",
      dueDate: due,
      subtotal,
      taxAmount,
      total,
      lines: {
        create: [
          {
            description: String(formData.get("description") || "Services"),
            quantity: 1,
            unitPrice: subtotal,
            lineTotal: subtotal,
          },
        ],
      },
    },
  });
  await postInvoiceIssueToLedger(invoice.id, user.id);

  if (jobId) {
    await syncJobStatus(jobId, companyId);
    revalidatePath(`/jobs/${jobId}`);
    revalidatePath("/jobs");
  }

  revalidatePath("/invoices");
  revalidatePath("/");
}

export async function updateInvoice(formData: FormData) {
  const { companyId, user, company } = await requireCompany();
  const id = String(formData.get("invoiceId") || "").trim();
  if (!id) throw new Error("Missing invoice");

  const invoice = await prisma.invoice.findFirst({
    where: { id, companyId },
  });
  if (!invoice) throw new Error("Invoice not found");
  if (invoice.status === "VOID" || invoice.status === "CANCELLED") {
    throw new Error("This invoice cannot be edited");
  }

  let parsed: { description?: string; quantity?: number | string; unitPrice?: number | string }[] =
    [];
  try {
    parsed = JSON.parse(String(formData.get("linesJson") || "[]"));
  } catch {
    throw new Error("Could not read invoice lines");
  }
  if (!Array.isArray(parsed) || !parsed.length) {
    throw new Error("Add at least one line");
  }

  const lines = parsed.map((row, i) => {
    const description = String(row.description || "").trim() || `Line ${i + 1}`;
    const quantity = Number(row.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("Each line needs a quantity greater than zero");
    }
    const unitPrice = toCents(Number(row.unitPrice) || 0);
    if (unitPrice < 0) throw new Error("Prices cannot be negative");
    return {
      description,
      quantity,
      unitPrice,
      lineTotal: Math.round(unitPrice * quantity),
    };
  });

  const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
  const taxAmount = salesTaxCents(company, subtotal);
  const total = subtotal + taxAmount;
  if (total < invoice.amountPaid) {
    throw new Error("Total cannot be less than the amount already paid");
  }

  const dueDate = optionalFormDate(formData.get("dueDate"));
  const notes = optionalFormString(formData.get("notes"));

  const status =
    invoice.amountPaid >= total && total > 0
      ? "PAID"
      : invoice.amountPaid > 0
        ? "PARTIAL"
        : invoice.status === "PAID"
          ? "SENT"
          : invoice.status;

  await prisma.$transaction([
    prisma.invoiceLine.deleteMany({ where: { invoiceId: invoice.id } }),
    prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        dueDate,
        notes,
        subtotal,
        taxAmount,
        total,
        status,
        lines: { create: lines },
      },
    }),
  ]);
  await postInvoiceIssueToLedger(invoice.id, user.id);

  if (invoice.jobId) {
    await syncJobStatus(invoice.jobId, companyId);
    revalidatePath(`/jobs/${invoice.jobId}`);
    revalidatePath("/jobs");
  }

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${invoice.id}`);
  revalidatePath("/receivables");
  revalidatePath("/payments");
  revalidatePath("/");
}

export async function voidInvoice(formData: FormData) {
  const { companyId, user } = await requireCompany();
  const id = String(formData.get("invoiceId") || "").trim();
  if (!id) throw new Error("Missing invoice");

  const invoice = await prisma.invoice.findFirst({ where: { id, companyId } });
  if (!invoice) throw new Error("Invoice not found");
  if (invoice.status === "VOID" || invoice.status === "CANCELLED") {
    throw new Error("This invoice is already void");
  }
  if (invoice.amountPaid > 0) {
    throw new Error("Reverse or refund payments on this invoice before voiding it");
  }

  await prisma.invoice.update({
    where: { id: invoice.id },
    data: {
      status: "VOID",
      notes: invoice.notes ? `${invoice.notes}\n[Voided]` : "Voided",
    },
  });
  await voidJournal({
    companyId,
    sourceType: "invoice",
    sourceId: invoice.id,
    actorUserId: user.id,
    date: invoice.issueDate,
  });

  if (invoice.jobId) {
    await syncJobStatus(invoice.jobId, companyId);
    revalidatePath(`/jobs/${invoice.jobId}`);
    revalidatePath("/jobs");
  }
  revalidatePath("/invoices");
  revalidatePath(`/invoices/${invoice.id}`);
  revalidatePath("/receivables");
  revalidatePath("/financial-reports");
  revalidatePath("/");
}

export async function recordPayment(formData: FormData) {
  const { companyId, user, company } = await requireCompany();
  const invoiceId = String(formData.get("invoiceId") || "") || null;
  const saleId = String(formData.get("saleId") || "") || null;
  const amount = dollarsToCents(formData.get("amount"));
  const payeeKey = String(formData.get("payeeKey") || "");
  const [payeeType, payeeId] = payeeKey.split(":");

  if (amount <= 0) throw new Error("Amount must be greater than zero");
  if (invoiceId && saleId) {
    throw new Error("Select either an invoice or a POS sale, not both");
  }
  if (payeeType !== "customer" && payeeType !== "supplier") {
    throw new Error("Select a customer or supplier");
  }

  const rawMethod = String(formData.get("method") || "BANK").trim();
  const method =
    rawMethod.toUpperCase() === DEFERRED_PAYMENT_CODE || rawMethod === DEFERRED_PAYMENT_LABEL
      ? DEFERRED_PAYMENT_CODE
      : rawMethod;
  const isDeferred = method === DEFERRED_PAYMENT_CODE;
  const paidAt = parseFormDateOrNow(formData.get("paidAt"));

  if (payeeType === "supplier") {
    if (invoiceId || saleId) {
      throw new Error("Supplier payments cannot be linked to an invoice or POS sale");
    }
    const supplier = await prisma.supplier.findFirst({ where: { id: payeeId, companyId } });
    if (!supplier) throw new Error("Supplier not found");

    const category = String(formData.get("category") || "Other").trim() || "Other";
    const description = String(formData.get("description") || "").trim() || null;
    const jobId = String(formData.get("jobId") || "") || null;
    let jobNumber: string | null = null;
    if (jobId) {
      const job = await prisma.job.findFirst({ where: { id: jobId, companyId } });
      if (!job) throw new Error("Job not found");
      jobNumber = job.number;
    }

    if (isDeferred) {
      const noteParts = [
        DEFERRED_PAYMENT_LABEL,
        category ? `Category: ${category}` : null,
        description,
        jobNumber ? `Job: ${jobNumber}` : null,
      ].filter(Boolean);
      const purchase = await prisma.supplierPurchase.create({
        data: {
          companyId,
          supplierId: supplier.id,
          name: description || `${DEFERRED_PAYMENT_LABEL} — ${category}`,
          unit: "each",
          quantity: 1,
          unitCost: amount,
          totalCost: amount,
          purchasedAt: paidAt,
          notes: noteParts.join(" · "),
        },
      });
      await postDeferredSupplierToLedger(purchase.id, user.id);
      revalidatePath("/payments");
      revalidatePath("/payables");
      revalidatePath("/suppliers");
      revalidatePath(`/suppliers/${supplier.id}`);
      revalidatePath("/financial-reports");
      revalidatePath("/");
      redirect("/payables");
    }

    let receiptData: string | null | undefined;
    try {
      receiptData = await receiptFromForm(formData);
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : "Could not upload receipt");
    }

    const noteParts = [
      `Supplier payment — ${supplier.name}`,
      category ? `Category: ${category}` : null,
      description,
    ].filter(Boolean);

    const payment = await prisma.payment.create({
      data: {
        companyId,
        kind: PAYMENT_KIND_OPERATIONAL,
        supplierId: supplier.id,
        amount,
        method,
        paidAt,
        notes: noteParts.join(" · "),
        reference: supplier.name,
      },
    });

    // P&L category companion — cash is counted once via Payment (linked by paymentId).
    const expense = await prisma.expense.create({
      data: {
        companyId,
        category,
        description,
        amount,
        date: paidAt,
        paymentMethod: method,
        jobId,
        supplierId: supplier.id,
        paymentId: payment.id,
        paid: true,
        ...(receiptData !== undefined ? { receiptData } : {}),
      },
    });

    // If this pays off a deferred supplier payable, settle it (keep the row).
    const openPayable = await prisma.supplierPurchase.findFirst({
      where: {
        companyId,
        supplierId: supplier.id,
        totalCost: amount,
        settledPaymentId: null,
        OR: [
          { name: { contains: DEFERRED_PAYMENT_LABEL, mode: "insensitive" } },
          { notes: { contains: DEFERRED_PAYMENT_LABEL, mode: "insensitive" } },
        ],
      },
      orderBy: { purchasedAt: "asc" },
      select: { id: true },
    });
    if (openPayable) {
      await prisma.supplierPurchase.update({
        where: { id: openPayable.id },
        data: { settledPaymentId: payment.id, settledAt: paidAt },
      });
      await postPayableSettlementToLedger(openPayable.id, payment.id, user.id);
    } else {
      await postExpenseToLedger(expense.id, user.id);
    }
  } else {
    const customer = await prisma.customer.findFirst({ where: { id: payeeId, companyId } });
    if (!customer) throw new Error("Customer not found");
    if (isOwnerDrawingsCustomer(customer.name)) {
      throw new Error(
        `${MANAGER_OWNER_CUSTOMER_NAME} belongs under Salary Payments — use Add Salary Payments`,
      );
    }

    if (isDeferred) {
      const invoice = await retryOnUniqueConstraint(async () => {
        const number = await nextNumber("INV", "invoice", companyId);
        return prisma.invoice.create({
          data: {
            companyId,
            number,
            customerId: customer.id,
            status: "SENT",
            issueDate: paidAt,
            dueDate: paidAt,
            subtotal: amount,
            taxAmount: salesTaxCents(company, amount),
            total: amount + salesTaxCents(company, amount),
            amountPaid: 0,
            notes: `${DEFERRED_PAYMENT_LABEL} recorded on Payments`,
            lines: {
              create: [
                {
                  description: DEFERRED_PAYMENT_LABEL,
                  quantity: 1,
                  unitPrice: amount,
                  lineTotal: amount,
                },
              ],
            },
          },
        });
      });
      await postInvoiceIssueToLedger(invoice.id, user.id);
      revalidatePath("/payments");
      revalidatePath("/receivables");
      revalidatePath("/invoices");
      revalidatePath("/financial-reports");
      revalidatePath("/");
      redirect("/receivables");
    }

    if (invoiceId) {
      const invoice = await prisma.invoice.findFirst({ where: { id: invoiceId, companyId } });
      if (!invoice) throw new Error("Invoice not found");
    }

    if (saleId) {
      const sale = await prisma.sale.findFirst({
        where: { id: saleId, companyId, status: "COMPLETED", isRefund: false },
      });
      if (!sale) throw new Error("POS sale not found");
      const balance = Math.max(0, sale.total - sale.amountPaid);
      if (amount > balance) throw new Error("Amount exceeds outstanding balance");

      const posReceipt = await prisma.payment.create({
        data: {
          companyId,
          kind: PAYMENT_KIND_OPERATIONAL,
          customerId: customer.id,
          saleId,
          amount,
          method,
          reference: sale.number,
          paidAt,
          notes: "POS receivable payment",
        },
      });
      await postReceivableCashToLedger(posReceipt.id, user.id);

      await prisma.sale.update({
        where: { id: sale.id },
        data: { amountPaid: sale.amountPaid + amount },
      });
    } else {
      const customerPayment = await prisma.payment.create({
        data: {
          companyId,
          kind: PAYMENT_KIND_OPERATIONAL,
          customerId: customer.id,
          invoiceId,
          amount,
          method,
          reference: String(formData.get("reference") || "") || null,
          paidAt,
          notes: String(formData.get("notes") || "") || null,
        },
      });
      await postReceivableCashToLedger(customerPayment.id, user.id);

      if (invoiceId) {
        const invoice = await prisma.invoice.findFirstOrThrow({
          where: { id: invoiceId, companyId },
        });
        const amountPaid = invoice.amountPaid + amount;
        const status =
          amountPaid >= invoice.total ? "PAID" : amountPaid > 0 ? "PARTIAL" : invoice.status;

        await prisma.invoice.update({
          where: { id: invoice.id },
          data: { amountPaid, status },
        });

        if (invoice.jobId) {
          await syncJobStatus(invoice.jobId, companyId);
          revalidatePath(`/jobs/${invoice.jobId}`);
          revalidatePath("/jobs");
        }
      }
    }
  }

  revalidatePath("/payments");
  revalidatePath("/invoices");
  revalidatePath("/receivables");
  revalidatePath("/payables");
  revalidatePath("/financial-reports");
  revalidatePath("/pos");
  revalidatePath("/jobs");
  revalidatePath("/");
}

export async function recordSalaryPayment(formData: FormData) {
  const { companyId, user } = await requireCompany();
  const payeeId = String(formData.get("payeeId") || "");
  const amount = dollarsToCents(formData.get("amount"));
  const method = String(formData.get("method") || "BANK");
  const paidAt = parseFormDateOrNow(formData.get("paidAt"));

  if (amount <= 0) throw new Error("Amount must be greater than zero");
  if (!payeeId) throw new Error("Select an employee");

  const employee = await prisma.employee.findFirst({ where: { id: payeeId, companyId } });
  if (!employee) throw new Error("Employee not found");

  const name = `${employee.firstName} ${employee.lastName}`.trim() || employee.role || "Employee";
  const ownerDrawing = isOwnerEmployee(employee);

  const salaryPayment = await prisma.payment.create({
    data: {
      companyId,
      kind: PAYMENT_KIND_SALARY,
      employeeId: employee.id,
      amount,
      method,
      paidAt,
      notes: ownerDrawing ? "Owner drawing" : `Salary — ${name}`,
      reference: ownerDrawing ? OWNER_POSITION_LABEL : name,
    },
  });
  await postSalaryToLedger(salaryPayment.id, user.id);

  revalidatePath("/payments");
  revalidatePath("/employees");
  revalidatePath("/financial-reports");
  revalidatePath("/");
}

export async function recordLoanProceeds(formData: FormData) {
  const { companyId, user } = await requireCompany();
  const cash = dollarsToCents(formData.get("amount"));
  const principalRaw = dollarsToCents(formData.get("principal"));
  const method = String(formData.get("method") || "BANK").trim() || "BANK";
  const paidAt = parseFormDateOrNow(formData.get("paidAt"));
  const lender = String(formData.get("lender") || "").trim();
  const agreementRef = String(formData.get("agreementRef") || "").trim();
  const notes = String(formData.get("notes") || "").trim();
  const existingLoanId = String(formData.get("loanId") || "").trim();
  const maturityDate = parseFormDate(formData.get("maturityDate"));

  if (cash <= 0) throw new Error("Cash received must be greater than zero");
  const principal = principalRaw > 0 ? principalRaw : cash;
  if (principal < cash) {
    throw new Error("Principal borrowed cannot be less than cash received");
  }
  const interest = principal - cash;

  let loanId = existingLoanId || null;
  if (loanId) {
    const loan = await prisma.loan.findFirst({ where: { id: loanId, companyId } });
    if (!loan) throw new Error("Loan not found");
  } else {
    const created = await prisma.loan.create({
      data: {
        companyId,
        lender: lender || "Lender",
        agreementRef: agreementRef || null,
        openedAt: paidAt,
        maturityDate,
        notes: notes || null,
      },
    });
    loanId = created.id;
  }

  const loan = await prisma.loan.findFirst({ where: { id: loanId, companyId } });
  const lenderName = loan?.lender || lender || "Lender";

  const payment = await prisma.payment.create({
    data: {
      companyId,
      kind: PAYMENT_KIND_LOAN,
      loanId,
      amount: cash,
      principalCents: principal,
      interestCents: interest,
      method,
      paidAt,
      reference: loan?.agreementRef || agreementRef || lenderName,
      notes: notes || `Loan proceeds — ${lenderName}`,
    },
  });
  await postLoanProceedsToLedger(payment.id, user.id);

  revalidatePath("/payments");
  revalidatePath("/financial-reports");
  revalidatePath("/");
}

export async function recordLoanRepayment(formData: FormData) {
  const { companyId, user } = await requireCompany();
  const cash = dollarsToCents(formData.get("amount"));
  const interest = dollarsToCents(formData.get("interest"));
  const method = String(formData.get("method") || "BANK").trim() || "BANK";
  const paidAt = parseFormDateOrNow(formData.get("paidAt"));
  const loanId = String(formData.get("loanId") || "").trim();
  const notes = String(formData.get("notes") || "").trim();

  if (cash <= 0) throw new Error("Amount paid must be greater than zero");
  if (interest < 0 || interest > cash) {
    throw new Error("Interest cannot exceed the amount paid");
  }
  const principal = cash - interest;
  if (!loanId) throw new Error("Select a loan");

  const loan = await prisma.loan.findFirst({ where: { id: loanId, companyId } });
  if (!loan) throw new Error("Loan not found");

  const payment = await prisma.payment.create({
    data: {
      companyId,
      kind: PAYMENT_KIND_LOAN_REPAY,
      loanId,
      amount: cash,
      principalCents: principal,
      interestCents: interest,
      method,
      paidAt,
      reference: loan.agreementRef || loan.lender,
      notes: notes || `Loan repayment — ${loan.lender}`,
    },
  });
  await postLoanRepaymentToLedger(payment.id, user.id);

  revalidatePath("/payments");
  revalidatePath("/financial-reports");
  revalidatePath("/");
}

export async function recordOwnerCapital(formData: FormData) {
  const { companyId, user } = await requireCompany();
  const amount = dollarsToCents(formData.get("amount"));
  const method = String(formData.get("method") || "BANK").trim() || "BANK";
  const paidAt = parseFormDateOrNow(formData.get("paidAt"));
  const notes = String(formData.get("notes") || "").trim();

  if (amount <= 0) throw new Error("Amount must be greater than zero");

  const payment = await prisma.payment.create({
    data: {
      companyId,
      kind: PAYMENT_KIND_EQUITY,
      amount,
      method,
      paidAt,
      reference: "Owner capital",
      notes: notes || "Owner capital injection",
    },
  });
  await postOwnerCapitalToLedger(payment.id, user.id);

  revalidatePath("/payments");
  revalidatePath("/financial-reports");
  revalidatePath("/");
}

export async function createJob(formData: FormData) {
  const { companyId } = await requireCompany();
  const customerId = String(formData.get("customerId"));
  const customer = await prisma.customer.findFirst({ where: { id: customerId, companyId } });
  if (!customer) throw new Error("Customer not found");

  await prisma.job.create({
    data: {
      companyId,
      number: await nextNumber("JOB", "job", companyId),
      customerId,
      title: String(formData.get("title") || "").trim(),
      contractValue: dollarsToCents(formData.get("contractValue")),
      status: "UPDATE_ENGAGEMENT_PERIOD",
      notes: String(formData.get("notes") || "") || null,
    },
  });
  revalidatePath("/jobs");
}

export async function updateJobNotes(formData: FormData) {
  const { companyId } = await requireCompany();
  const jobId = String(formData.get("jobId") || "").trim();
  if (!jobId) throw new Error("Missing job");

  const job = await prisma.job.findFirst({ where: { id: jobId, companyId } });
  if (!job) throw new Error("Job not found");

  const notes = String(formData.get("notes") || "").trim() || null;
  await prisma.job.update({
    where: { id: jobId },
    data: { notes },
  });
  revalidatePath("/jobs");
  revalidatePath(`/jobs/${jobId}`);
}

export async function addTimeEntry(formData: FormData) {
  const { companyId } = await requireCompany();
  const employeeId = String(formData.get("employeeId"));
  const jobId = String(formData.get("jobId") || "") || null;

  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, companyId },
  });
  if (!employee) throw new Error("Employee not found");

  if (jobId) {
    const job = await prisma.job.findFirst({ where: { id: jobId, companyId } });
    if (!job) throw new Error("Job not found");
  }

  await prisma.timeEntry.create({
    data: {
      employeeId,
      jobId,
      date: parseFormDateOrNow(formData.get("date")),
      hours: Number(formData.get("hours") || 0),
      overtimeHours: Number(formData.get("overtimeHours") || 0),
      hourlyRate: employee.hourlyRate,
      notes: String(formData.get("notes") || "") || null,
    },
  });

  revalidatePath("/jobs");
  revalidatePath("/employees");
  revalidatePath(`/employees/${employeeId}`);
}

export async function clockInEmployee(formData: FormData) {
  const { companyId } = await requireCompany();
  const employeeId = String(formData.get("employeeId") || "").trim();
  if (!employeeId) throw new Error("Missing employee");

  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, companyId },
  });
  if (!employee) throw new Error("Employee not found");

  const open = await prisma.timeEntry.findFirst({
    where: { employeeId, clockInAt: { not: null }, clockOutAt: null },
  });
  if (open) throw new Error("Already clocked in — clock out first");

  const now = new Date();
  await prisma.timeEntry.create({
    data: {
      employeeId,
      date: now,
      clockInAt: now,
      clockOutAt: null,
      hours: 0,
      overtimeHours: 0,
      hourlyRate: employee.hourlyRate,
    },
  });

  revalidatePath("/employees");
  revalidatePath(`/employees/${employeeId}`);
}

export async function clockOutEmployee(formData: FormData) {
  const { companyId } = await requireCompany();
  const employeeId = String(formData.get("employeeId") || "").trim();
  if (!employeeId) throw new Error("Missing employee");

  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, companyId },
  });
  if (!employee) throw new Error("Employee not found");

  const open = await prisma.timeEntry.findFirst({
    where: { employeeId, clockInAt: { not: null }, clockOutAt: null },
    orderBy: { clockInAt: "desc" },
  });
  if (!open || !open.clockInAt) throw new Error("Not clocked in");

  const now = new Date();
  const ms = now.getTime() - open.clockInAt.getTime();
  const hours = Math.max(0, Math.round((ms / 3_600_000) * 100) / 100);

  await prisma.timeEntry.update({
    where: { id: open.id },
    data: {
      clockOutAt: now,
      hours,
      hourlyRate: employee.hourlyRate,
    },
  });

  revalidatePath("/employees");
  revalidatePath(`/employees/${employeeId}`);
}

export async function updateTimeEntryPayment(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  if (!id) throw new Error("Missing time entry");

  const entry = await prisma.timeEntry.findFirst({
    where: { id },
    include: { employee: { select: { id: true, companyId: true, hourlyRate: true } } },
  });
  if (!entry || entry.employee.companyId !== companyId) {
    throw new Error("Time entry not found");
  }
  if (entry.employee.hourlyRate > 0 || entry.hourlyRate > 0) {
    throw new Error("Payment is calculated from the hourly rate");
  }

  const raw = String(formData.get("paymentAmount") || "").trim();
  const paymentAmount = raw === "" ? null : dollarsToCents(formData.get("paymentAmount"));

  await prisma.timeEntry.update({
    where: { id },
    data: { paymentAmount },
  });

  revalidatePath("/employees");
  revalidatePath(`/employees/${entry.employeeId}`);
}

export async function assignEmployeeToJob(formData: FormData) {
  const { companyId } = await requireCompany();
  const jobId = String(formData.get("jobId") || "").trim();
  const employeeId = String(formData.get("employeeId") || "").trim();
  if (!jobId || !employeeId) throw new Error("Missing job or employee");

  const job = await prisma.job.findFirst({ where: { id: jobId, companyId } });
  if (!job) throw new Error("Job not found");

  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, companyId, active: true },
  });
  if (!employee) throw new Error("Employee not found");

  const existing = await prisma.jobEmployee.findUnique({
    where: { jobId_employeeId: { jobId, employeeId } },
  });
  if (existing) throw new Error("Employee is already assigned to this job");

  const hourlyRateRaw = String(formData.get("hourlyRate") || "").trim();
  const hourlyRate = hourlyRateRaw
    ? dollarsToCents(formData.get("hourlyRate"))
    : employee.hourlyRate;
  const hoursRequired = Math.max(0, Number(formData.get("hoursRequired") || 0) || 0);

  await prisma.jobEmployee.create({
    data: { jobId, employeeId, hourlyRate, hoursRequired },
  });
  revalidatePath(`/jobs/${jobId}`);
  revalidatePath("/jobs");
}

export async function updateJobEmployee(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  if (!id) throw new Error("Missing assignment");

  const row = await prisma.jobEmployee.findFirst({
    where: { id, job: { companyId } },
    include: { job: { select: { id: true } } },
  });
  if (!row) throw new Error("Assignment not found");

  const hourlyRate = dollarsToCents(formData.get("hourlyRate"));
  const hoursRequired = Math.max(0, Number(formData.get("hoursRequired") || 0) || 0);

  await prisma.jobEmployee.update({
    where: { id },
    data: { hourlyRate, hoursRequired },
  });
  revalidatePath(`/jobs/${row.job.id}`);
  revalidatePath("/jobs");
}

export async function removeJobEmployee(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  if (!id) throw new Error("Missing assignment");

  const row = await prisma.jobEmployee.findFirst({
    where: { id, job: { companyId } },
    include: { job: { select: { id: true } } },
  });
  if (!row) throw new Error("Assignment not found");

  await prisma.jobEmployee.delete({ where: { id } });
  revalidatePath(`/jobs/${row.job.id}`);
  revalidatePath("/jobs");
}

export async function assignEmployeeToInvoice(formData: FormData) {
  const { companyId } = await requireCompany();
  const invoiceId = String(formData.get("invoiceId") || "").trim();
  const employeeId = String(formData.get("employeeId") || "").trim();
  if (!invoiceId || !employeeId) throw new Error("Missing invoice or employee");

  const invoice = await prisma.invoice.findFirst({ where: { id: invoiceId, companyId } });
  if (!invoice) throw new Error("Invoice not found");

  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, companyId, active: true },
  });
  if (!employee) throw new Error("Employee not found");

  const existing = await prisma.invoiceEmployee.findUnique({
    where: { invoiceId_employeeId: { invoiceId, employeeId } },
  });
  if (existing) throw new Error("Employee is already assigned to this invoice");

  await prisma.invoiceEmployee.create({
    data: { invoiceId, employeeId },
  });
  revalidatePath(`/invoices/${invoiceId}`);
  if (invoice.jobId) revalidatePath(`/jobs/${invoice.jobId}`);
}

export async function removeInvoiceEmployee(formData: FormData) {
  const { companyId } = await requireCompany();
  const id = String(formData.get("id") || "").trim();
  if (!id) throw new Error("Missing assignment");

  const row = await prisma.invoiceEmployee.findFirst({
    where: { id, invoice: { companyId } },
    include: { invoice: { select: { id: true, jobId: true } } },
  });
  if (!row) throw new Error("Assignment not found");

  await prisma.invoiceEmployee.delete({ where: { id } });
  revalidatePath(`/invoices/${row.invoice.id}`);
  if (row.invoice.jobId) revalidatePath(`/jobs/${row.invoice.jobId}`);
}

export type PosLineInput = {
  productId: string;
  quantity: number;
  /** Cents — required when product.variablePrice */
  unitPrice?: number;
  /** e.g. Colour: Red, Size: L */
  variantLabel?: string;
};

async function buildPosLines(
  companyId: string,
  lines: PosLineInput[],
  opts?: { enforceOutOfStock?: boolean },
) {
  const products = await prisma.product.findMany({
    where: { companyId, id: { in: lines.map((l) => l.productId) } },
    include: { variables: { orderBy: { sortOrder: "asc" } } },
  });
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));

  const outOfStock: { name: string; requested: number; available: number }[] = [];

  const built = lines.map((line) => {
    const product = byId[line.productId];
    if (!product) throw new Error("Product missing");
    const trackStock = product.trackStock && !product.isService;
    const variables: ProductVariableDef[] = product.variables.map((v) => ({
      name: v.name,
      options: parseVariableOptions(v.options),
    }));
    const tracksOptions = hasOptionStock(variables);
    const variant = String(line.variantLabel || "").trim();

    if (trackStock) {
      if (tracksOptions) {
        if (!variant) {
          outOfStock.push({
            name: product.name,
            requested: line.quantity,
            available: 0,
          });
        } else {
          const hit = findOptionForVariantLabel(variables, variant);
          const available = hit?.option.qty ?? 0;
          if (!hit || available < line.quantity) {
            outOfStock.push({
              name: hit ? `${product.name} (${hit.option.label})` : product.name,
              requested: line.quantity,
              available,
            });
          }
        }
      } else if (product.stockQty < line.quantity) {
        outOfStock.push({
          name: product.name,
          requested: line.quantity,
          available: product.stockQty,
        });
      }
    }

    let unitPrice = product.unitPrice;
    const optionHit = variant ? findOptionForVariantLabel(variables, variant) : null;
    const resolvedOptionPrice =
      optionHit != null
        ? resolveOptionUnitPrice(optionHit.option, product.unitPrice, product.variablePrice)
        : null;

    if (resolvedOptionPrice != null) {
      unitPrice = resolvedOptionPrice;
    } else if (product.variablePrice) {
      const override = Number(line.unitPrice);
      if (!Number.isFinite(override) || override < 0) {
        throw new Error(`Enter a price for ${product.name}`);
      }
      unitPrice = Math.round(override);
    } else if (line.unitPrice != null && Number.isFinite(line.unitPrice)) {
      // Ignore client overrides for fixed-price items without per-option pricing
      unitPrice = product.unitPrice;
    }

    const description = variant ? `${product.name} (${variant})` : product.name;
    const lineTotal = Math.round(unitPrice * line.quantity);
    return {
      productId: product.id,
      description,
      quantity: line.quantity,
      unitPrice,
      lineTotal,
      trackStock,
      variantLabel: variant || undefined,
      variables,
      tracksOptions,
    };
  });

  if (opts?.enforceOutOfStock && outOfStock.length) {
    return { error: "out_of_stock" as const, outOfStock, built, byId };
  }

  return { built, byId, outOfStock };
}

/** Save or update an OPEN ticket (no payment / no stock movement yet). */
export async function saveOpenTicket(input: {
  ticketId?: string | null;
  lines: PosLineInput[];
  method?: string;
  customerId?: string | null;
  notes?: string;
  posRegisterId?: string | null;
}) {
  const { companyId, company } = await requireCompany();
  if (!input.lines.length) return { error: "Cart is empty" };

  const builtResult = await buildPosLines(companyId, input.lines);
  if ("error" in builtResult && builtResult.error) {
    return { error: "Could not save ticket" };
  }
  const { built } = builtResult;
  const subtotal = built.reduce((s, l) => s + l.lineTotal, 0);
  const taxOn = company.taxEnabled !== false;
  const vatRate = taxOn ? (company.vatRate ?? 0.125) : 0;
  const taxAmount = Math.round(subtotal * vatRate);
  const total = subtotal + taxAmount;

  let posRegisterId: string | null = input.posRegisterId || null;
  if (posRegisterId) {
    const reg = await prisma.posRegister.findFirst({
      where: { id: posRegisterId, companyId },
    });
    if (!reg) posRegisterId = null;
  }

  const customerId = input.customerId || null;
  if (customerId) {
    const customer = await prisma.customer.findFirst({
      where: { id: customerId, companyId },
    });
    if (!customer) return { error: "Customer not found" };
  }
  // Saved tickets stay on POS only — no Walk-in Customer / receivables until charged.

  if (input.ticketId) {
    const existing = await prisma.sale.findFirst({
      where: { id: input.ticketId, companyId, status: "OPEN" },
    });
    if (!existing) return { error: "Open ticket not found" };
    await prisma.saleLine.deleteMany({ where: { saleId: existing.id } });
    const sale = await prisma.sale.update({
      where: { id: existing.id },
      data: {
        customerId,
        posRegisterId,
        method: input.method || existing.method || "CASH",
        notes: input.notes || null,
        subtotal,
        taxAmount,
        total,
        amountPaid: 0,
        lines: {
          create: built.map(
            ({ productId, description, quantity, unitPrice, lineTotal, variantLabel }) => ({
              productId,
              description,
              quantity,
              unitPrice,
              lineTotal,
              variantLabel: variantLabel ?? null,
            }),
          ),
        },
      },
    });
    revalidatePath("/pos");
    return { ticketId: sale.id, number: sale.number };
  }

  const sale = await retryOnUniqueConstraint(async () =>
    prisma.sale.create({
      data: {
        companyId,
        number: await nextNumber("TKT", "sale", companyId),
        customerId,
        posRegisterId,
        status: "OPEN",
        subtotal,
        taxAmount,
        total,
        amountPaid: 0,
        method: input.method || "CASH",
        notes: input.notes || null,
        lines: {
          create: built.map(
            ({ productId, description, quantity, unitPrice, lineTotal, variantLabel }) => ({
              productId,
              description,
              quantity,
              unitPrice,
              lineTotal,
              variantLabel: variantLabel ?? null,
            }),
          ),
        },
      },
    }),
  );

  revalidatePath("/pos");
  return { ticketId: sale.id, number: sale.number };
}

export async function voidOpenTicket(ticketId: string, posRegisterId?: string | null) {
  const { companyId } = await requireCompany();
  const registers = await prisma.posRegister.findMany({
    where: { companyId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  const { resolveRegisterAccess } = await import("@/lib/register-access");
  const { readActiveRegisterIdFromCookies } = await import("@/lib/register-access-server");
  const cookieReg = await readActiveRegisterIdFromCookies();
  const access = resolveRegisterAccess(registers, posRegisterId || cookieReg);
  if (!access.canVoidTickets) {
    return { error: "Only POS register 1 can delete/void saved tickets." };
  }

  const sale = await prisma.sale.findFirst({
    where: { id: ticketId, companyId, status: "OPEN" },
  });
  if (!sale) return { error: "Open ticket not found" };
  await prisma.sale.update({
    where: { id: sale.id },
    data: { status: "VOID" },
  });
  revalidatePath("/pos");
  return { ok: true as const };
}

export async function setActivePosRegister(registerId: string) {
  const { companyId } = await requireCompany();
  const { cookies } = await import("next/headers");
  const { POS_REGISTER_COOKIE } = await import("@/lib/register-access");
  const id = String(registerId || "").trim();
  if (id) {
    const reg = await prisma.posRegister.findFirst({ where: { id, companyId } });
    if (!reg) return { error: "Register not found" };
  }
  const store = await cookies();
  if (!id) {
    store.delete(POS_REGISTER_COOKIE);
  } else {
    store.set(POS_REGISTER_COOKIE, id, { path: "/", maxAge: 60 * 60 * 24 * 365 });
  }
  revalidatePath("/pos");
  revalidatePath("/inventory");
  revalidatePath("/");
  return { ok: true as const };
}

export async function completePosSale(input: {
  lines: PosLineInput[];
  method?: string;
  payments?: { method: string; amount: number }[];
  customerId?: string | null;
  notes?: string;
  honeyPersons?: string | null;
  posRegisterId?: string | null;
  ticketId?: string | null;
  discountPercent?: number;
  dueDate?: string | null;
}) {
  const { companyId, company, user } = await requireCompany();
  const { isFreeRetailTier, parsePlanTier } = await import("@/lib/tier");
  const planTier = parsePlanTier(company.planTier);

  if (!input.lines.length) {
    return { error: "Cart is empty" };
  }

  let posRegisterId: string | null = input.posRegisterId || null;
  if (isFreeRetailTier(planTier)) {
    if (!posRegisterId) {
      return { error: "Select a named POS register (Settings → POS)" };
    }
    const reg = await prisma.posRegister.findFirst({
      where: { id: posRegisterId, companyId },
    });
    if (!reg) return { error: "POS register not found" };
  } else if (posRegisterId) {
    const reg = await prisma.posRegister.findFirst({
      where: { id: posRegisterId, companyId },
    });
    if (!reg) posRegisterId = null;
  }

  let builtResult;
  try {
    builtResult = await buildPosLines(companyId, input.lines, {
      enforceOutOfStock: company.featureOutOfStockWarn === true,
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not price cart" };
  }

  if ("error" in builtResult && builtResult.error === "out_of_stock") {
    const first = builtResult.outOfStock[0]!;
    const ownerEmail =
      user && "email" in user ? String((user as { email?: string | null }).email || "") : "";
    const { notifyOutOfStockAttempt } = await import("@/lib/stock-alerts");
    await notifyOutOfStockAttempt({
      companyId,
      companyName: company.name,
      toEmail: ownerEmail,
      productName: first.name,
      requestedQty: first.requested,
      availableQty: first.available,
    });
    return {
      error: `Out of stock: ${builtResult.outOfStock
        .map((o) => `${o.name} (have ${o.available}, need ${o.requested})`)
        .join("; ")}. An alert email was sent.`,
    };
  }

  const { built, byId } = builtResult;

  if (input.customerId) {
    const customer = await prisma.customer.findFirst({
      where: { id: input.customerId, companyId },
    });
    if (!customer) return { error: "Customer not found" };
  }

  const subtotal = built.reduce((s, l) => s + l.lineTotal, 0);
  const discountPercent = Math.max(0, Math.min(100, Number(input.discountPercent) || 0));
  const discountAmount = Math.round(subtotal * (discountPercent / 100));
  const taxable = Math.max(0, subtotal - discountAmount);
  const taxOn = company.taxEnabled !== false;
  const vatRate = taxOn ? (company.vatRate ?? 0.125) : 0;
  const taxAmount = Math.round(taxable * vatRate);
  const total = taxable + taxAmount;

  const paymentLines =
    input.payments && input.payments.length
      ? input.payments.map((p) => ({
          method: String(p.method || "CASH").trim().toUpperCase(),
          amount: Math.max(0, Math.round(Number(p.amount) || 0)),
        }))
      : [{ method: (input.method || "CASH").trim().toUpperCase(), amount: total }];

  const paidTotal = paymentLines.reduce((s, p) => s + p.amount, 0);
  if (paidTotal !== total) {
    return {
      error: `Payment total (${(paidTotal / 100).toFixed(2)}) must equal sale total (${(total / 100).toFixed(2)})`,
    };
  }

  const hasDeferred = paymentLines.some((p) => p.method === DEFERRED_PAYMENT_CODE);
  const amountPaid = paymentLines
    .filter((p) => p.method !== DEFERRED_PAYMENT_CODE)
    .reduce((s, p) => s + p.amount, 0);

  // Deferred / unpaid split balance needs a customer for receivables (Walk-in if none selected).
  let customerId = input.customerId || null;
  if (!customerId && amountPaid < total) {
    customerId = (await ensureWalkInCustomer(companyId)).id;
  }

  const saleMethod =
    paymentLines.length > 1
      ? "SPLIT"
      : paymentLines[0]?.method === DEFERRED_PAYMENT_CODE
        ? DEFERRED_PAYMENT_CODE
        : paymentLines[0]?.method || "CASH";

  const dueDate =
    hasDeferred && input.dueDate?.trim()
      ? new Date(input.dueDate.trim())
      : hasDeferred
        ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
        : null;

  const honeyPersons =
    company.receiptHoneyPersons === true
      ? String(input.honeyPersons || "").trim() || null
      : null;

  const lineCreate = built.map(
    ({ productId, description, quantity, unitPrice, lineTotal, variantLabel }) => ({
      productId,
      description,
      quantity,
      unitPrice,
      lineTotal,
      variantLabel: variantLabel ?? null,
    }),
  );

  let sale;
  try {
    if (input.ticketId) {
      const existing = await prisma.sale.findFirst({
        where: { id: input.ticketId, companyId, status: "OPEN" },
      });
      if (!existing) return { error: "Open ticket not found" };
      sale = await retryOnUniqueConstraint(() =>
        prisma.$transaction(async (tx) => {
          await tx.saleLine.deleteMany({ where: { saleId: existing.id } });
          return tx.sale.update({
            where: { id: existing.id },
            data: {
              customerId,
              posRegisterId,
              status: "COMPLETED",
              subtotal,
              taxAmount,
              total,
              amountPaid,
              discountPercent,
              discountAmount,
              method: saleMethod,
              dueDate,
              notes: input.notes || null,
              honeyPersons,
              soldAt: new Date(),
              number: existing.number.startsWith("TKT")
                ? await nextNumber("POS", "sale", companyId)
                : existing.number,
              lines: { create: lineCreate },
            },
          });
        }),
      );
    } else {
      sale = await retryOnUniqueConstraint(async () =>
        prisma.sale.create({
          data: {
            companyId,
            number: await nextNumber("POS", "sale", companyId),
            customerId,
            posRegisterId,
            status: "COMPLETED",
            subtotal,
            taxAmount,
            total,
            amountPaid,
            discountPercent,
            discountAmount,
            method: saleMethod,
            dueDate,
            notes: input.notes || null,
            honeyPersons,
            lines: { create: lineCreate },
          },
        }),
      );
    }
  } catch (err) {
    return {
      error: isUniqueConstraintError(err)
        ? "Could not assign a receipt number. Try charging again."
        : err instanceof Error
          ? err.message
          : "Could not complete sale",
    };
  }

  const stockUpdates: {
    productId: string;
    stockQty: number;
    variables: ProductVariableDef[] | null;
  }[] = [];

  try {
    for (const line of built) {
      if (!line.trackStock) continue;
      const product = byId[line.productId!];
      const variables: ProductVariableDef[] = (product?.variables || []).map((v) => ({
        name: v.name,
        options: parseVariableOptions(v.options),
      }));
      const unitCost = product
        ? resolveSaleUnitCost(product, variables, line.variantLabel)
        : 0;
      const updated = await applyProductStockDelta(line.productId!, -line.quantity, {
        variantLabel: line.variantLabel,
        movement: {
          type: "USAGE",
          quantity: -line.quantity,
          unitCost,
          reference: sale.number,
          notes: line.variantLabel ? `POS sale (${line.variantLabel})` : "POS sale",
        },
      });
      stockUpdates.push({
        productId: line.productId!,
        stockQty: updated.stockQty,
        variables: updated.variables,
      });

      // Low-stock email when feature enabled and item crosses min threshold
      if (company.featureLowStockEmail) {
        const updatedProduct = await prisma.product.findUnique({
          where: { id: line.productId! },
        });
        if (updatedProduct && updatedProduct.stockQty <= updatedProduct.minStock) {
          const ownerEmail =
            user && "email" in user ? String((user as { email?: string | null }).email || "") : "";
          if (ownerEmail) {
            const { sendEmail } = await import("@/lib/email");
            await sendEmail({
              to: ownerEmail,
              subject: `[CBManagement] Low stock — ${updatedProduct.name}`,
              text: [
                `Business: ${company.name}`,
                ``,
                `${updatedProduct.name} is low or out of stock.`,
                `Quantity on hand: ${updatedProduct.stockQty}`,
                `Minimum: ${updatedProduct.minStock}`,
                ``,
                `— Complete Business Management (CBManagement)`,
              ].join("\n"),
            });
          }
        }
      }
    }
  } catch (err) {
    // Sale already committed — return it but surface the stock failure so the cashier knows.
    return {
      error: `Sale ${sale.number} was saved but stock could not be updated: ${
        err instanceof Error ? err.message : "unknown error"
      }. Open Inventory to refresh, or contact support.`,
      saleId: sale.id,
      number: sale.number,
      total,
      method: saleMethod,
    };
  }

  const paymentCustomerId = customerId;

  try {
    for (const line of paymentLines) {
      if (line.method === DEFERRED_PAYMENT_CODE || line.amount <= 0) continue;
      await prisma.payment.create({
        data: {
          companyId,
          kind: PAYMENT_KIND_OPERATIONAL,
          customerId: paymentCustomerId,
          saleId: sale.id,
          amount: line.amount,
          method: line.method,
          reference: sale.number,
          notes: paymentLines.length > 1 ? "POS split payment" : "POS sale",
          paidAt: new Date(),
        },
      });
    }
  } catch (err) {
    return {
      error: `Sale ${sale.number} was saved but payment could not be recorded: ${
        err instanceof Error ? err.message : "unknown error"
      }. Open Payments to add it, or contact support.`,
      saleId: sale.id,
      number: sale.number,
      total,
      method: saleMethod,
    };
  }

  await postSaleToLedger(sale.id, user.id);

  revalidatePath("/pos");
  revalidatePath("/inventory");
  revalidatePath("/payments");
  revalidatePath("/receivables");
  revalidatePath("/financial-reports");
  revalidatePath("/");

  return {
    saleId: sale.id,
    number: sale.number,
    total,
    method: saleMethod,
    stockUpdates,
  };
}

/** Issue a full refund for a completed sale (both POS registers). Restores stock. */
export async function refundPosSale(saleId: string, posRegisterId?: string | null) {
  const { companyId, user } = await requireCompany();
  const original = await prisma.sale.findFirst({
    where: { id: saleId, companyId, status: "COMPLETED", isRefund: false },
    include: { lines: true },
  });
  if (!original) return { error: "Sale not found" };

  const already = await prisma.sale.findFirst({
    where: { companyId, refundOfSaleId: original.id, isRefund: true },
  });
  if (already) return { error: "This sale was already refunded" };

  let registerId: string | null = posRegisterId || original.posRegisterId || null;
  if (registerId) {
    const reg = await prisma.posRegister.findFirst({ where: { id: registerId, companyId } });
    if (!reg) registerId = null;
  }

  const refund = await retryOnUniqueConstraint(async () =>
    prisma.sale.create({
      data: {
        companyId,
        number: await nextNumber("REF", "sale", companyId),
        customerId: original.customerId,
        posRegisterId: registerId,
        status: "COMPLETED",
        subtotal: -Math.abs(original.subtotal),
        taxAmount: -Math.abs(original.taxAmount),
        total: -Math.abs(original.total),
        amountPaid: -Math.abs(original.total),
        discountPercent: original.discountPercent,
        discountAmount: -Math.abs(original.discountAmount),
        method: original.method,
        notes: `Refund of ${original.number}`,
        isRefund: true,
        refundOfSaleId: original.id,
        lines: {
          create: original.lines.map((l) => ({
            productId: l.productId,
            description: `Refund: ${l.description}`,
            quantity: l.quantity,
            unitPrice: -Math.abs(l.unitPrice),
            lineTotal: -Math.abs(l.lineTotal),
            variantLabel: l.variantLabel,
          })),
        },
      },
    }),
  );

  for (const line of original.lines) {
    if (!line.productId) continue;
    const product = await prisma.product.findFirst({
      where: { id: line.productId, companyId },
      include: { variables: { orderBy: { sortOrder: "asc" } } },
    });
    if (!product || !product.trackStock || product.isService) continue;

    const variantLabel =
      line.variantLabel?.trim() ||
      parseVariantFromDescription(product.name, line.description) ||
      undefined;
    const variables: ProductVariableDef[] = product.variables.map((v) => ({
      name: v.name,
      options: parseVariableOptions(v.options),
    }));

    await applyProductStockDelta(product.id, line.quantity, {
      variantLabel,
      movement: {
        type: "RETURN",
        quantity: line.quantity,
        unitCost: resolveSaleUnitCost(product, variables, variantLabel),
        reference: refund.number,
        notes: variantLabel
          ? `Refund of ${original.number} (${variantLabel})`
          : `Refund of ${original.number}`,
      },
    });
  }

  await postSaleToLedger(refund.id, user.id);

  revalidatePath("/pos");
  revalidatePath(`/pos/receipt/${original.id}`);
  revalidatePath("/inventory");
  revalidatePath("/reports");
  revalidatePath("/analytics");
  revalidatePath("/payments");
  revalidatePath("/financial-reports");
  revalidatePath("/");
  return { saleId: refund.id, number: refund.number, originalNumber: original.number };
}

/**
 * Void a completed POS receipt: restore stock, remove the linked payment, and set
 * status VOID so the sale is excluded from dashboard / reports / analytics.
 * Unlike refund, no reversing sale is created — metrics are scrubbed entirely.
 */
export async function voidPosSale(saleId: string, posRegisterId?: string | null) {
  const { companyId, user } = await requireCompany();
  const registers = await prisma.posRegister.findMany({
    where: { companyId },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  const { resolveRegisterAccess } = await import("@/lib/register-access");
  const { readActiveRegisterIdFromCookies } = await import("@/lib/register-access-server");
  const cookieReg = await readActiveRegisterIdFromCookies();
  const access = resolveRegisterAccess(registers, posRegisterId || cookieReg);
  if (!access.canRefund) {
    return { error: "You do not have permission to void receipts." };
  }

  const original = await prisma.sale.findFirst({
    where: { id: saleId, companyId, status: "COMPLETED", isRefund: false },
    include: { lines: true },
  });
  if (!original) return { error: "Sale not found" };

  const alreadyRefunded = await prisma.sale.findFirst({
    where: { companyId, refundOfSaleId: original.id, isRefund: true },
  });
  if (alreadyRefunded) {
    return { error: "This sale was refunded — void is not available. Use the refund record." };
  }

  for (const line of original.lines) {
    if (!line.productId) continue;
    const product = await prisma.product.findFirst({
      where: { id: line.productId, companyId },
      include: { variables: { orderBy: { sortOrder: "asc" } } },
    });
    if (!product || !product.trackStock || product.isService) continue;

    const variantLabel =
      line.variantLabel?.trim() ||
      parseVariantFromDescription(product.name, line.description) ||
      undefined;
    const variables: ProductVariableDef[] = product.variables.map((v) => ({
      name: v.name,
      options: parseVariableOptions(v.options),
    }));

    await applyProductStockDelta(product.id, line.quantity, {
      variantLabel,
      movement: {
        type: "RETURN",
        quantity: line.quantity,
        unitCost: resolveSaleUnitCost(product, variables, variantLabel),
        reference: original.number,
        notes: variantLabel
          ? `Void of ${original.number} (${variantLabel})`
          : `Void of ${original.number}`,
      },
    });
  }

  // Scrub POS payment rows tied to this receipt (income / dashboard / reports).
  await prisma.payment.deleteMany({
    where: {
      companyId,
      OR: [{ saleId: original.id }, { reference: original.number }],
    },
  });

  await prisma.sale.update({
    where: { id: original.id },
    data: {
      status: "VOID",
      notes: original.notes
        ? `${original.notes}\n[Voided]`
        : "Voided — inventory restored; excluded from sales metrics",
    },
  });

  await voidJournal({
    companyId,
    sourceType: "sale",
    sourceId: original.id,
    actorUserId: user.id,
  });

  revalidatePath("/pos");
  revalidatePath(`/pos/receipt/${original.id}`);
  revalidatePath("/inventory");
  revalidatePath("/reports");
  revalidatePath("/payments");
  revalidatePath("/receivables");
  revalidatePath("/analytics");
  revalidatePath("/");
  return { ok: true as const, saleId: original.id, number: original.number };
}
