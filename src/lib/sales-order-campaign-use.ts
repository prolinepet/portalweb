import type { Prisma } from '@prisma/client';
import { campaignDiscountCents, campaignItemValue, moneyCents, readStoredBonusItems, type StoredBonusItem } from './campaign-bonus';
import { prisma } from './prisma';

export const campaignOrderEditMessage = 'As condições comerciais e os itens ficam vinculados à campanha aplicada.';
export const campaignBonusIntegrationMessage = 'Envie o pedido de venda vinculado para integrar os itens da bonificação.';

export const campaignErpSelect = {
  orderDiscountCents: true,
  availableCents: true,
  usedCents: true,
  salePriceTableId: true,
  bonusOrderId: true,
  bonusItems: true,
  bonusPriceTableId: true,
  bonusOrder: {
    select: {
      id: true, status: true, erpOrderNumber: true,
      items: { select: { sku: true, quantity: true, inventoryItem: { select: { sku: true } } } },
    },
  },
} satisfies Prisma.SalesOrderCampaignUseSelect;

type CampaignErpUse = Prisma.SalesOrderCampaignUseGetPayload<{ select: typeof campaignErpSelect }>;
type BonusErpItem = { orderId: number; sku: string; quantity: number; priceTableCode: string };

export function formatErpDiscountOrd(percentage: number): string {
  if (!Number.isFinite(percentage) || percentage <= 0) return '0';
  const rounded = Math.round((percentage + Number.EPSILON * Math.max(1, percentage)) * 1000) / 1000;
  return rounded.toFixed(3).replace(/\.?0+$/, '');
}

export function formatErpOrderDiscountPct(discountCents: number, orderBeforeCampaignCents: number): string {
  if (!(discountCents > 0 && orderBeforeCampaignCents > 0) || !Number.isFinite(orderBeforeCampaignCents)) return '0';
  const thousandthsOfPercent = Math.round(discountCents * 100_000 / orderBeforeCampaignCents);
  return formatErpDiscountOrd(Math.min(100_000, thousandthsOfPercent) / 1000);
}

export function hasIntegratedErpOrder(order: { erpOrderNumber: string | null; status: string }): boolean {
  return Boolean(order.erpOrderNumber || /^(INTEGRADO|INTEGRATED|EXPEDIDO|FATURADO)$/i.test(order.status.trim()));
}

export function getCampaignErpDiscountCents(orderTotal: number, use: CampaignErpUse | null): number {
  if (!use) return 0;
  if (use.orderDiscountCents > 0) return use.orderDiscountCents;
  if (!use.bonusOrder || hasIntegratedErpOrder(use.bonusOrder)) return 0;
  return campaignDiscountCents(use.availableCents / 100, orderTotal, use.usedCents);
}

export async function getBonusErpItems(
  orderId: number,
  priceTableId: number | null,
  items: { sku?: string | null; quantity: number; inventoryItem?: { sku?: string | null } | null }[],
): Promise<BonusErpItem[]> {
  const table = priceTableId && await prisma.priceTable.findUnique({
    where: { id: priceTableId },
    select: { nrtabpre: true },
  });
  const priceTableCode = table ? table.nrtabpre.trim() : '';
  if (!priceTableCode || !items.length) {
    throw new Error('A bonificação está sem itens ou sem código de tabela de preço.');
  }
  return items.map(item => {
    const sku = (item.sku || item.inventoryItem?.sku || '').trim();
    if (!sku || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new Error('A bonificação contém item sem SKU ou quantidade válida.');
    }
    return { orderId, sku, quantity: item.quantity, priceTableCode };
  });
}

export async function getSavedBonusErpItems(orderId: number, use: CampaignErpUse | null, includeIntegrated = false) {
  const stored = readStoredBonusItems(use?.bonusItems);
  if (stored) return stored.length ? getBonusErpItems(orderId, use?.bonusPriceTableId ?? null, stored) : [];
  if (!use?.bonusOrder || (!includeIntegrated && hasIntegratedErpOrder(use.bonusOrder))) return [];
  return getBonusErpItems(orderId, use.bonusPriceTableId, use.bonusOrder.items);
}

export function findCampaignOrderUse(db: Prisma.TransactionClient, orderId: number) {
  return db.salesOrderCampaignUse.findFirst({
    where: { OR: [{ orderId }, { bonusOrderId: orderId }] },
    select: { orderId: true, bonusOrderId: true, orderDiscountCents: true },
  });
}

export async function getCampaignBonusOrderItems(priceTableId: number, requested: unknown, db: Prisma.TransactionClient = prisma) {
  if (!Array.isArray(requested) || requested.length === 0) {
    return { error: 'Selecione pelo menos um item para receber a bonificação.' } as const;
  }

  const quantities = new Map<number, number>();
  for (const item of requested) {
    const id = item?.inventoryItemId;
    const quantity = item?.quantity;
    if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647 ||
        !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647 || quantities.has(id)) {
      return { error: 'Os itens de bonificação devem ser únicos e ter quantidade inteira positiva.' } as const;
    }
    quantities.set(id, quantity);
  }

  const prices = await db.priceTableItem.findMany({
    where: {
      priceTableId,
      inventoryItemId: { in: [...quantities.keys()] },
      inventoryItem: { active: true },
    },
    select: {
      inventoryItemId: true,
      unitPrice: true,
      inventoryItem: {
        select: {
          name: true, sku: true, unit: true, width: true, length: true, grammage: true,
          unitWeightKg: true, commercialFamily: { select: { priceBy: true } },
        },
      },
    },
  });
  if (prices.length !== quantities.size) {
    return { error: 'Há itens indisponíveis na tabela de preços da venda.' } as const;
  }

  const items: StoredBonusItem[] = prices.map(({ inventoryItemId, unitPrice, inventoryItem }) => {
    const { name, sku, unit, width, length, grammage, unitWeightKg } = inventoryItem;
    const quantity = quantities.get(inventoryItemId)!;
    const lineTotal = campaignItemValue({ quantity, unitPrice, width, length, grammage, inventoryItem });
    return {
      inventoryItemId, name, sku, unit, width, length, grammage, unitWeightKg,
      priceBy: inventoryItem.commercialFamily?.priceBy ?? null, quantity, unitPrice, lineTotal,
    };
  });
  if (items.some(item => !Number.isFinite(item.lineTotal) || moneyCents(item.lineTotal) <= 0)) {
    return { error: 'Há itens sem valor válido na tabela de preços da venda.' } as const;
  }
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  return { priceTableId, items, subtotal } as const;
}
