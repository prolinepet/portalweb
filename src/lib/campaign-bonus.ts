export const CAMPAIGN_BONUS_ORDER_TYPE = 2;

export type CampaignBonusRequest = {
  campaignCode: string;
  mode: 'DISCOUNT' | 'ITEMS';
  items?: { inventoryItemId: number; quantity: number }[];
};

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

export function campaignItemValue(item: PricedItem): number {
  const priceBy = String(item.inventoryItem?.commercialFamily?.priceBy ?? '').trim().toUpperCase();
  const factor = priceBy === 'WEIGHT' || priceBy === 'PESO' ? campaignItemWeight(item) : item.quantity;
  return item.unitPrice * factor;
}

export function moneyCents(value: number): number {
  return Math.round((value + Number.EPSILON * Math.max(1, Math.abs(value))) * 100);
}

export function campaignDiscountCents(bonusValue: number, netOrderValue: number): number {
  const netCents = netOrderValue * 100;
  const payableCents = Math.floor(netCents + Number.EPSILON * Math.max(1, Math.abs(netCents)));
  return Math.max(0, Math.min(moneyCents(bonusValue), payableCents));
}

export function distributeCampaignDiscount(
  lines: { base: number; lineTotal: number; discountPct: number }[],
  discountCents: number,
): number[] {
  const netTotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  if (!discountCents || !netTotal) return lines.map(line => line.discountPct);

  return lines.map(line => {
    const share = discountCents * line.lineTotal / netTotal;
    return line.base > 0 ? line.discountPct + share / line.base : line.discountPct;
  });
}
