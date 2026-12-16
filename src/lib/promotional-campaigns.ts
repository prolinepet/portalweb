import { prisma } from "./prisma";
import type { Prisma } from "@prisma/client";
import { moneyCents } from "./campaign-bonus";
import { getPrimaryOrderPriceTable } from "./order-price-table";

type CampaignOrderItem = {
  quantity?: number | null;
  unitPrice?: number | null;
  discountPct?: number | null;
  discountValue?: number | null;
  width?: number | null;
  length?: number | null;
  grammage?: number | null;
  sku?: string | null;
  inventoryItem?: {
    id?: number | null;
    unitWeightKg?: number | null;
    commercialFamilyId?: number | null;
    commercialFamily?: {
      id?: number | null;
      erpCode?: string | null;
      priceBy?: string | null;
    } | null;
  } | null;
};

type CampaignOrder = {
  customerDoc?: string | null;
  paymentTerms?: string | null;
  clientId?: number | null;
  orderTypeId?: number | null;
  createdBy?: { doc?: string | null } | null;
  orderType?: { codtipoped?: number | null } | null;
  items?: CampaignOrderItem[];
};

type CampaignRow = {
  id?: number;
  campaignCode: string;
  campaignDescription: string;
  active: boolean;
  customerDocInitial?: string | null;
  customerDocFinal?: string | null;
  representativeDocInitial?: string | null;
  representativeDocFinal?: string | null;
  orderTypeCodeInitial?: string | null;
  orderTypeCodeFinal?: string | null;
  priceTableCodeInitial?: string | null;
  priceTableCodeFinal?: string | null;
  commercialFamilyCodeInitial?: string | null;
  commercialFamilyCodeFinal?: string | null;
  itemCodeInitial?: string | null;
  itemCodeFinal?: string | null;
  paymentConditionCodeInitial?: string | null;
  paymentConditionCodeFinal?: string | null;
  quantityInitial?: number | null;
  quantityFinal?: number | null;
  valueInitial?: number | null;
  valueFinal?: number | null;
  weightInitial?: number | null;
  weightFinal?: number | null;
  discountType: number;
  discountTypeValue: number;
};

type CampaignBenefit = {
  campaignCode: string;
  campaignDescription: string;
  eligibleQuantity: number;
  bonusValue: number;
  eligibleValue: number;
  eligibleWeight: number;
  discountType: number;
  discountTypeValue: number;
};

export type PromotionalCampaignResult = CampaignBenefit & { campaigns: CampaignBenefit[] };

function normalizeDigits(value: unknown): string {
  return String(value ?? "").replace(/\D+/g, "");
}

function normalizeText(value: unknown): string {
  return String(value ?? "").trim().toUpperCase();
}

function normalizeNumericString(value: unknown): string {
  const raw = String(value ?? "").trim().replace(",", ".");
  if (!raw) return "";
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) return normalizeText(value);
  const sign = raw.startsWith("-") ? "-" : "";
  const unsigned = raw.replace(/^[+-]/, "");
  const parts = unsigned.split(".");
  const intPart = (parts[0] || "").replace(/^0+(?=\d)/, "") || "0";
  const decimalPart = parts.length > 1 ? parts.slice(1).join("").replace(/0+$/, "") : "";
  return decimalPart ? `${sign}${intPart}.${decimalPart}` : `${sign}${intPart}`;
}

function isNumericLike(value: string): boolean {
  return /^-?\d+(?:\.\d+)?$/.test(value);
}

function compareMixed(candidate: string, bound: string): number {
  if (isNumericLike(candidate) && isNumericLike(bound)) {
    const [candidateInt, candidateFrac = ""] = candidate.replace("-", "").split(".");
    const [boundInt, boundFrac = ""] = bound.replace("-", "").split(".");
    const candidateNegative = candidate.startsWith("-");
    const boundNegative = bound.startsWith("-");
    if (candidateNegative !== boundNegative) {
      return candidateNegative ? -1 : 1;
    }
    const sameSignFactor = candidateNegative ? -1 : 1;
    if (candidateInt.length !== boundInt.length) {
      return candidateInt.length > boundInt.length ? sameSignFactor : -sameSignFactor;
    }
    if (candidateInt !== boundInt) {
      return candidateInt > boundInt ? sameSignFactor : -sameSignFactor;
    }
    const fracLength = Math.max(candidateFrac.length, boundFrac.length);
    const candidateFracNormalized = candidateFrac.padEnd(fracLength, "0");
    const boundFracNormalized = boundFrac.padEnd(fracLength, "0");
    if (candidateFracNormalized === boundFracNormalized) return 0;
    return candidateFracNormalized > boundFracNormalized ? sameSignFactor : -sameSignFactor;
  }
  return candidate.localeCompare(bound, "pt-BR", { sensitivity: "base" });
}

function isWithinRange(candidateRaw: string | number, initialRaw: string, finalRaw: string, mode: "digits" | "mixed"): boolean {
  if (typeof candidateRaw === "number") {
    if (!Number.isFinite(candidateRaw)) return false;
    // Totals can pick up floating-point noise when summing weights and values.
    const compareBound = (raw: string) => {
      const bound = Number(raw);
      const difference = candidateRaw - bound;
      const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(candidateRaw), Math.abs(bound));
      return Math.abs(difference) <= tolerance ? 0 : difference;
    };
    return (!initialRaw || compareBound(initialRaw) >= 0) && (!finalRaw || compareBound(finalRaw) <= 0);
  }

  const normalize = mode === "digits" ? normalizeDigits : normalizeNumericString;
  const candidate = normalize(candidateRaw);
  const initial = normalize(initialRaw);
  const final = normalize(finalRaw);

  if (!candidate) return !initial && !final;
  if (initial && compareMixed(candidate, initial) < 0) return false;
  if (final && compareMixed(candidate, final) > 0) return false;
  return true;
}

function extractPaymentConditionCode(paymentTerms: string | null | undefined): string {
  const raw = String(paymentTerms ?? "").trim();
  const match = raw.match(/\[(\d+)\]/);
  return match?.[1] ?? (/^\d+$/.test(raw) ? raw : "");
}

function computeWeightKg(item: CampaignOrderItem): number {
  const unitWeight = Number(item.inventoryItem?.unitWeightKg ?? 0);
  const quantity = Number(item.quantity ?? 0);
  if (Number.isFinite(unitWeight) && unitWeight > 0 && Number.isFinite(quantity) && quantity > 0) {
    return unitWeight * quantity;
  }

  const width = Number(item.width ?? 0);
  const length = Number(item.length ?? 0);
  const grammage = Number(item.grammage ?? 0);
  if (width > 0 && length > 0 && grammage > 0 && quantity > 0) {
    const areaM2 = (length / 1000) * (width / 1000);
    return (areaM2 * grammage * quantity) / 1000;
  }
  return 0;
}

function familyPriceBy(item: CampaignOrderItem): "UNIT" | "WEIGHT" {
  const priceBy = normalizeText(item.inventoryItem?.commercialFamily?.priceBy);
  return priceBy === "WEIGHT" || priceBy === "PESO" ? "WEIGHT" : "UNIT";
}

function computeEligibleValue(item: CampaignOrderItem): number {
  const quantity = Number(item.quantity ?? 0);
  const unitPrice = Number(item.unitPrice ?? 0);
  const base = familyPriceBy(item) === "WEIGHT" ? computeWeightKg(item) * unitPrice : quantity * unitPrice;
  const pct = Number(item.discountPct ?? 0);
  const discountValue = Number(item.discountValue ?? 0);
  const unitFactor = familyPriceBy(item) === "WEIGHT" ? computeWeightKg(item) : quantity;
  return Math.max(0, base - (base * pct) / 100 - unitFactor * discountValue);
}

function computeEligibleQuantity(item: CampaignOrderItem): number {
  const quantity = Number(item.quantity ?? 0);
  return Number.isFinite(quantity) && quantity > 0 ? quantity : 0;
}

type CampaignRangeField = {
  [Key in keyof CampaignRow]: Key extends `${infer Field}Initial` ? Field : never;
}[keyof CampaignRow] & string;

const selectionFields = [
  "customerDoc",
  "representativeDoc",
  "orderTypeCode",
  "priceTableCode",
  "commercialFamilyCode",
  "itemCode",
  "paymentConditionCode",
] as const;

function buildRangeFilter(
  rows: CampaignRow[],
  field: CampaignRangeField,
  mode: "digits" | "mixed",
  defaultUpperBound: RegExp,
  requirement: "required" | "optional" = "optional",
) {
  const ranges = rows.map((row) => ({
    row,
    initial: normalizeText(row[`${field}Initial`]),
    final: normalizeText(row[`${field}Final`]),
  }));
  let configuredRanges = ranges.filter(({ initial, final }) =>
    initial || (final && !defaultUpperBound.test(final)),
  );
  if (
    !configuredRanges.length &&
    (field === "customerDoc" ||
      field === "representativeDoc" ||
      field === "orderTypeCode" ||
      field === "priceTableCode" ||
      field === "paymentConditionCode")
  ) {
    // The ERP can send a broad upper bound on a row dedicated to this criterion.
    configuredRanges = ranges.filter(({ row, final }) =>
      defaultUpperBound.test(final) &&
      selectionFields.every((other) =>
        other === field ||
        (!normalizeText(row[`${other}Initial`]) && !normalizeText(row[`${other}Final`])),
      ),
    );
  }
  return (candidate: string | number) =>
    (!configuredRanges.length && requirement === "optional") ||
    configuredRanges.some(({ initial, final }) => isWithinRange(candidate, initial, final, mode));
}

async function resolvePriceTableCodesByInventoryItem(
  clientId: number | null | undefined,
  orderTypeId: number | null | undefined,
  items: CampaignOrderItem[],
  db: Prisma.TransactionClient,
  savedPriceTableId?: number,
): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!clientId || !orderTypeId) return out;

  const inventoryItemIds = Array.from(
    new Set(
      items
        .map((item) => Number(item.inventoryItem?.id ?? 0))
        .filter((value) => Number.isFinite(value) && value > 0),
    ),
  );
  if (!inventoryItemIds.length) return out;

  const priceTableId = savedPriceTableId ?? await getPrimaryOrderPriceTable(Math.trunc(clientId), Math.trunc(orderTypeId));
  if (!priceTableId) return out;

  const rows = await db.priceTableItem.findMany({
    where: {
      priceTableId,
      inventoryItemId: { in: inventoryItemIds.map((id) => Math.trunc(id)) },
      priceTable: { situacao: 1 },
    },
    select: {
      inventoryItemId: true,
      priceTable: { select: { nrtabpre: true } },
    },
  });

  for (const { inventoryItemId, priceTable } of rows) {
    const code = priceTable.nrtabpre.trim();
    if (code) out.set(inventoryItemId, code);
  }
  return out;
}

export async function ensurePromotionalCampaignTable(): Promise<void> {
  const g = global as typeof globalThis & { __promotionalCampaignTableEnsured?: boolean };
  if (g.__promotionalCampaignTableEnsured) return;
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS \`promotionalcampaign\` (
      \`id\` INT NOT NULL AUTO_INCREMENT,
      \`campaignCode\` VARCHAR(30) NOT NULL,
      \`campaignDescription\` VARCHAR(120) NOT NULL,
      \`active\` TINYINT(1) NOT NULL DEFAULT 1,
      \`customerDocInitial\` VARCHAR(20) NULL,
      \`customerDocFinal\` VARCHAR(20) NULL,
      \`representativeDocInitial\` VARCHAR(20) NULL,
      \`representativeDocFinal\` VARCHAR(20) NULL,
      \`orderTypeCodeInitial\` VARCHAR(20) NULL,
      \`orderTypeCodeFinal\` VARCHAR(20) NULL,
      \`priceTableCodeInitial\` VARCHAR(20) NULL,
      \`priceTableCodeFinal\` VARCHAR(20) NULL,
      \`commercialFamilyCodeInitial\` VARCHAR(20) NULL,
      \`commercialFamilyCodeFinal\` VARCHAR(20) NULL,
      \`itemCodeInitial\` VARCHAR(50) NULL,
      \`itemCodeFinal\` VARCHAR(50) NULL,
      \`paymentConditionCodeInitial\` VARCHAR(20) NULL,
      \`paymentConditionCodeFinal\` VARCHAR(20) NULL,
      \`quantityInitial\` INT NULL,
      \`quantityFinal\` INT NULL,
      \`valueInitial\` FLOAT NULL,
      \`valueFinal\` FLOAT NULL,
      \`weightInitial\` FLOAT NULL,
      \`weightFinal\` FLOAT NULL,
      \`discountType\` INT NOT NULL DEFAULT 1,
      \`discountTypeValue\` FLOAT NOT NULL DEFAULT 0,
      \`createdAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      \`updatedAt\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      PRIMARY KEY (\`id\`),
      KEY \`promotionalcampaign_campaignCode_idx\` (\`campaignCode\`),
      KEY \`promotionalcampaign_active_idx\` (\`active\`),
      KEY \`promotionalcampaign_description_idx\` (\`campaignDescription\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await prisma.$executeRawUnsafe(`
    ALTER TABLE \`promotionalcampaign\`
      ADD COLUMN IF NOT EXISTS \`quantityInitial\` INT NULL AFTER \`paymentConditionCodeFinal\`,
      ADD COLUMN IF NOT EXISTS \`quantityFinal\` INT NULL AFTER \`quantityInitial\`
  `);
  await prisma.$executeRawUnsafe(`
    ALTER TABLE \`promotionalcampaign\`
      DROP INDEX IF EXISTS \`promotionalcampaign_campaignCode_key\`
  `);
  await prisma.$executeRawUnsafe(`
    ALTER TABLE \`promotionalcampaign\`
      ADD INDEX IF NOT EXISTS \`promotionalcampaign_campaignCode_idx\` (\`campaignCode\`)
  `);
  g.__promotionalCampaignTableEnsured = true;
}

export async function getPromotionalCampaignsForOrder(
  order: CampaignOrder,
  db: Prisma.TransactionClient = prisma,
  savedPriceTableId?: number,
): Promise<PromotionalCampaignResult | null> {
  await ensurePromotionalCampaignTable();

  const items = Array.isArray(order.items) ? order.items : [];
  if (!items.length) return null;

  const campaigns = (await db.promotionalCampaign.findMany({
    where: { active: true },
    orderBy: [{ campaignCode: "asc" }, { id: "asc" }],
  })) as CampaignRow[];

  if (!campaigns.length) return null;

  const customerDoc = normalizeDigits(order.customerDoc);
  const representativeDoc = normalizeDigits(order.createdBy?.doc);
  const orderTypeCode = String(order.orderType?.codtipoped ?? "").trim();
  const paymentConditionCode = extractPaymentConditionCode(order.paymentTerms);
  const priceTableCodesByInventoryItem = await resolvePriceTableCodesByInventoryItem(
    order.clientId, order.orderTypeId, items, db, savedPriceTableId,
  );

  const campaignsByCode = new Map<string, CampaignRow[]>();
  for (const campaign of campaigns) {
    const code = String(campaign.campaignCode ?? "").trim();
    if (!code) continue;
    const group = campaignsByCode.get(code) ?? [];
    group.push(campaign);
    campaignsByCode.set(code, group);
  }

  const eligibleCampaigns: CampaignBenefit[] = [];
  let bestCampaign: CampaignBenefit | null = null;

  for (const [campaignCode, group] of campaignsByCode) {
    if (
      !buildRangeFilter(group, "customerDoc", "digits", /^9{15}$/, "required")(customerDoc) ||
      !buildRangeFilter(group, "representativeDoc", "digits", /^9{15}$/, "required")(representativeDoc) ||
      !buildRangeFilter(group, "orderTypeCode", "mixed", /^999$/, "required")(orderTypeCode) ||
      !buildRangeFilter(group, "paymentConditionCode", "mixed", /^99999$/, "required")(paymentConditionCode)
    ) {
      continue;
    }

    const matchesPriceTable = buildRangeFilter(group, "priceTableCode", "mixed", /^Z+$/, "required");
    const matchesCommercialFamily = buildRangeFilter(group, "commercialFamilyCode", "mixed", /^Z+$/);
    const matchesItemCode = buildRangeFilter(group, "itemCode", "mixed", /^Z+$/);
    const eligibleItems = items.filter((item) => {
      const inventoryItemId = Number(item.inventoryItem?.id ?? 0);
      const priceTableCode = inventoryItemId ? priceTableCodesByInventoryItem.get(inventoryItemId) ?? "" : "";
      const commercialFamilyCode =
        String(item.inventoryItem?.commercialFamily?.erpCode ?? item.inventoryItem?.commercialFamilyId ?? "").trim();
      const itemCode = String(item.sku ?? "").trim();

      return matchesPriceTable(priceTableCode) && matchesCommercialFamily(commercialFamilyCode) && matchesItemCode(itemCode);
    });

    if (!eligibleItems.length) continue;

    const eligibleQuantity = eligibleItems.reduce((sum, item) => sum + computeEligibleQuantity(item), 0);
    const eligibleValue = eligibleItems.reduce((sum, item) => sum + computeEligibleValue(item), 0);
    const eligibleWeight = eligibleItems.reduce((sum, item) => sum + computeWeightKg(item), 0);

    if (
      !buildRangeFilter(group, "quantity", "mixed", /^999999999$/)(eligibleQuantity) ||
      !buildRangeFilter(group, "value", "mixed", /^999999999$/)(eligibleValue) ||
      !buildRangeFilter(group, "weight", "mixed", /^999999999$/)(eligibleWeight)
    ) {
      continue;
    }

    const config = group[0];
    const discountType = Number(config.discountType ?? 1);
    const discountTypeValue = Number(config.discountTypeValue ?? 0);
    const bonusValue = discountType === 1 ? eligibleValue * (discountTypeValue / 100) : discountTypeValue;

    if (!Number.isFinite(bonusValue) || bonusValue < 0) continue;

    const candidate: CampaignBenefit = {
      campaignCode,
      campaignDescription: String(config.campaignDescription ?? "").trim(),
      eligibleQuantity,
      bonusValue,
      eligibleValue,
      eligibleWeight,
      discountType,
      discountTypeValue,
    };
    eligibleCampaigns.push(candidate);

    if (
      !bestCampaign ||
      candidate.bonusValue > bestCampaign.bonusValue ||
      (candidate.bonusValue === bestCampaign.bonusValue &&
        candidate.campaignCode.localeCompare(bestCampaign.campaignCode, "pt-BR", { sensitivity: "base" }) < 0)
    ) {
      bestCampaign = candidate;
    }
  }

  if (!bestCampaign) return null;
  return {
    ...bestCampaign,
    campaignDescription: eligibleCampaigns.length === 1
      ? bestCampaign.campaignDescription
      : `Bonificação de ${eligibleCampaigns.length} campanhas`,
    bonusValue: eligibleCampaigns.reduce((sum, campaign) => sum + moneyCents(campaign.bonusValue), 0) / 100,
    campaigns: eligibleCampaigns,
  };
}
