import type { Prisma } from '@prisma/client';
import { CAMPAIGN_BONUS_ORDER_TYPE, campaignItemValue, moneyCents } from './campaign-bonus';
import { getPrimaryOrderPriceTable } from './order-price-table';
import { prisma } from './prisma';

export const campaignOrderEditMessage = 'As condições comerciais e os itens ficam vinculados à campanha aplicada.';

export function findCampaignOrderUse(db: Prisma.TransactionClient, orderId: number) {
  return db.salesOrderCampaignUse.findFirst({
    where: { OR: [{ orderId }, { bonusOrderId: orderId }] },
    select: { orderId: true, bonusOrderId: true },
  });
}

export async function getCampaignBonusOrderItems(clientId: number, requested: unknown) {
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

  const orderType = await prisma.orderType.findFirst({
    where: { codtipoped: CAMPAIGN_BONUS_ORDER_TYPE, situacao: 1, kind: 'BONIFICACAO' },
    select: { id: true },
  });
  const priceTableId = orderType && await getPrimaryOrderPriceTable(clientId, orderType.id);
  if (!orderType || !priceTableId) {
    return { error: 'O cliente não tem tabela de bonificação vinculada ao tipo de pedido 2.' } as const;
  }

  const prices = await prisma.priceTableItem.findMany({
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
    return { error: 'Há itens indisponíveis na tabela de bonificação do cliente.' } as const;
  }

  const items = prices.map(({ inventoryItemId, unitPrice, inventoryItem }) => {
    const { name, sku, unit, width, length, grammage } = inventoryItem;
    const quantity = quantities.get(inventoryItemId)!;
    const lineTotal = campaignItemValue({ quantity, unitPrice, width, length, grammage, inventoryItem });
    return { inventoryItemId, name, sku, unit, width, length, grammage, quantity, unitPrice, lineTotal };
  });
  if (items.some(item => !Number.isFinite(item.lineTotal) || moneyCents(item.lineTotal) <= 0)) {
    return { error: 'Há itens sem valor válido na tabela de bonificação do cliente.' } as const;
  }
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  return { orderTypeId: orderType.id, priceTableId, items, subtotal } as const;
}
