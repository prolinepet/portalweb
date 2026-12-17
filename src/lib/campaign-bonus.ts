export type CampaignBonusRequest = {
  campaignCodes: string[];
  availableCents: number;
  mode: 'DISCOUNT' | 'ITEMS';
  items?: { inventoryItemId: number; quantity: number }[];
};

export type StoredBonusItem = {
  inventoryItemId: number;
  name: string;
  sku: string | null;
  unit: string | null;
  width: number | null;
  length: number | null;
  grammage: number | null;
  unitWeightKg: number | null;
  priceBy: string | null;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
};

export function readStoredBonusItems(value: unknown): StoredBonusItem[] | null {
  return Array.isArray(value) ? value as StoredBonusItem[] : null;
}

type PricedItem = {
  quantity: number;
  unitPrice: number;
  width?: number | null;
  length?: number | null;
  grammage?: number | null;
  inventoryItem?: {
    unitWeightKg?: number | null;
    commercialFamily?: { priceBy?: string | null } | null;
  } | null;
};

export function campaignItemWeight(item: PricedItem): number {
  const unitWeight = Number(item.inventoryItem?.unitWeightKg ?? 0);
  if (unitWeight > 0) return unitWeight * item.quantity;
  const { width = 0, length = 0, grammage = 0 } = item;
  if (width && length && grammage && width > 0 && length > 0 && grammage > 0) {
    return (width / 1000) * (length / 1000) * grammage * item.quantity / 1000;
  }
  return 0;
}

export function campaignItemPriceFactor(item: PricedItem): number {
  const priceBy = String(item.inventoryItem?.commercialFamily?.priceBy ?? '').trim().toUpperCase();
  return priceBy === 'WEIGHT' || priceBy === 'PESO' ? campaignItemWeight(item) : item.quantity;
}

export function canEditCampaignOrder(order: { status?: string; erpOrderNumber?: string | null }): boolean {
  const status = order.status?.trim().toUpperCase();
  return !order.erpOrderNumber && (status === 'OPEN' || status === 'ORÇAMENTO' || status === 'ORCAMENTO');
}

export function isLegacyCampaignDiscount(use: {
  bonusOrderId?: number | null; bonusItems?: unknown; orderDiscountCents: number; usedCents: number;
}): boolean {
  return !use.bonusOrderId && !Array.isArray(use.bonusItems) && !use.orderDiscountCents && use.usedCents > 0;
}

export function campaignItemValue(item: PricedItem): number {
  return item.unitPrice * campaignItemPriceFactor(item);
}

export function campaignOrderNetValue(items: (PricedItem & { discountPct?: number; discountValue?: number })[]): number {
  return items.reduce((total, item) => {
    const factor = campaignItemPriceFactor(item);
    const base = item.unitPrice * factor;
    const discount = base * (Number(item.discountPct ?? 0) / 100) + factor * Number(item.discountValue ?? 0);
    return total + base - discount;
  }, 0);
}

export function moneyCents(value: number): number {
  return Math.round((value + Number.EPSILON * Math.max(1, Math.abs(value))) * 100);
}

export function campaignDiscountCents(bonusValue: number, netOrderValue: number, bonusItemsCents = 0): number {
  const netCents = netOrderValue * 100;
  const payableCents = Math.floor(netCents + Number.EPSILON * Math.max(1, Math.abs(netCents)));
  return Math.max(0, Math.min(moneyCents(bonusValue) - bonusItemsCents, payableCents));
}
