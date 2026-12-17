import type { Prisma } from '@prisma/client';
import { getServerSession } from 'next-auth';
import { authOptions } from './auth';
import { campaignDiscountCents, campaignItemPriceFactor, campaignOrderNetValue, canEditCampaignOrder, isLegacyCampaignDiscount, moneyCents, readStoredBonusItems, type StoredBonusItem } from './campaign-bonus';
import { getPromotionalCampaignsForOrder } from './promotional-campaigns';
import { canAccessOrder, shouldRestrictToLinkedClients } from './sales-order-access';
import { findCampaignOrderUse } from './sales-order-campaign-use';

export class OrderItemEditError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
  }
}

export async function getOrderItemEditorId(): Promise<number> {
  const session = await getServerSession(authOptions);
  const userId = Number((session?.user as { id?: string } | undefined)?.id);
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new OrderItemEditError('Sessão expirada.', 401);
  }
  return userId;
}

export async function lockOrderForItemEdit(tx: Prisma.TransactionClient, orderId: number, userId: number) {
  const link = await findCampaignOrderUse(tx, orderId);
  const saleId = link?.orderId ?? orderId;
  const bonusId = link?.bonusOrderId ?? saleId;
  await tx.$queryRaw`SELECT id FROM salesorder WHERE id IN (${saleId}, ${bonusId}) ORDER BY id FOR UPDATE`;

  const sale = await tx.salesOrder.findUnique({
    where: { id: saleId },
    select: {
      id: true, clientId: true, customerDoc: true, status: true, erpOrderNumber: true, paymentTerms: true, updatedAt: true,
      orderTypeId: true, orderType: { select: { codtipoped: true } },
      createdBy: { select: { doc: true } },
      campaignUse: { include: { bonusOrder: { select: { id: true, status: true, erpOrderNumber: true, total: true } } } },
    },
  });
  if (!sale || (saleId !== orderId && sale.campaignUse?.bonusOrderId !== orderId)) {
    throw new OrderItemEditError('Pedido não encontrado.', 404);
  }
  if (await shouldRestrictToLinkedClients(userId, tx) && !await canAccessOrder(userId, sale, tx)) {
    throw new OrderItemEditError('Sem acesso a este pedido.', 403);
  }

  const use = sale.campaignUse;
  if (use && (!canEditCampaignOrder(sale) || (use.bonusOrder && !canEditCampaignOrder(use.bonusOrder)))) {
    throw new OrderItemEditError('Edite os itens enquanto a venda e a bonificação estiverem em aberto.');
  }
  if (use && isLegacyCampaignDiscount(use)) {
    throw new OrderItemEditError('Este pedido tem desconto de campanha rateado nos itens e mantém o cálculo original.');
  }
  return { orderId, sale, isBonusOrder: saleId !== orderId };
}

type EditContext = Awaited<ReturnType<typeof lockOrderForItemEdit>>;

export async function recalculateOrderAfterItemEdit(
  tx: Prisma.TransactionClient,
  context: EditContext,
  updatedBonusItems?: StoredBonusItem[],
) {
  const { orderId, sale, isBonusOrder } = context;
  const use = sale.campaignUse;
  const loadItems = (id: number) => tx.salesOrderItem.findMany({
    where: { orderId: id },
    include: { inventoryItem: { select: {
      id: true, unitWeightKg: true, commercialFamilyId: true,
      commercialFamily: { select: { erpCode: true, priceBy: true } },
    } } },
  });
  const items = await loadItems(orderId);
  if (isBonusOrder && !items.length) {
    throw new OrderItemEditError('Para retirar todos os itens bonificados, exclua o pedido de bonificação vinculado.');
  }

  let subtotal = 0;
  let itemDiscount = 0;
  for (const item of items) {
    const factor = campaignItemPriceFactor(item);
    const base = item.unitPrice * factor;
    const discount = base * (item.discountPct / 100) + factor * item.discountValue;
    if (use && (!Number.isFinite(base) || base < 0 || !Number.isFinite(discount) ||
        !Number.isInteger(item.quantity) || item.quantity < 1 ||
        item.discountPct < 0 || item.discountPct > 100 || item.discountValue < 0 ||
        discount - base > Number.EPSILON * Math.max(1, base))) {
      throw new OrderItemEditError('Confira a quantidade, o preço e os descontos dos itens do pedido.', 400);
    }
    subtotal += base;
    itemDiscount += discount;
    const lineTotal = Math.max(0, base - discount);
    if (item.lineTotal !== lineTotal) {
      await tx.salesOrderItem.update({ where: { id: item.id }, data: { lineTotal } });
    }
  }

  const itemTotal = subtotal - itemDiscount;
  const saleUpdatedAt = new Date(Math.max(Date.now(), sale.updatedAt.getTime() + 1));
  let orderDiscountCents = 0;
  if (use) {
    const saleItems = isBonusOrder ? await loadItems(sale.id) : items;
    const campaign = await getPromotionalCampaignsForOrder({ ...sale, items: saleItems }, tx, use.salePriceTableId);
    const availableCents = moneyCents(campaign?.bonusValue ?? 0);
    if (!Number.isSafeInteger(availableCents) || availableCents > 2147483647) {
      throw new OrderItemEditError('O bônus calculado ultrapassa o valor permitido para o pedido.');
    }
    const storedBonus = updatedBonusItems ?? readStoredBonusItems(use.bonusItems);
    const bonusItemsCents = storedBonus
      ? moneyCents(storedBonus.reduce((sum, item) => sum + item.lineTotal, 0))
      : use.bonusOrder ? moneyCents(isBonusOrder ? itemTotal : use.bonusOrder.total) : 0;
    if (!Number.isSafeInteger(bonusItemsCents) || bonusItemsCents > 2147483647) {
      throw new OrderItemEditError('O total dos itens bonificados ultrapassa o valor permitido.');
    }
    const saleNet = isBonusOrder ? campaignOrderNetValue(saleItems) : itemTotal;
    const saleDiscountCents = campaignDiscountCents(campaign?.bonusValue ?? 0, saleNet, bonusItemsCents);
    const usedCents = use.bonusOrder || storedBonus ? bonusItemsCents : saleDiscountCents;
    await tx.salesOrderCampaignUse.update({
      where: { orderId: sale.id },
      data: {
        availableCents, usedCents, orderDiscountCents: saleDiscountCents, bonusItems: updatedBonusItems,
        ...(campaign && { campaignCode: campaign.campaignCode, campaignDescription: campaign.campaignDescription }),
      },
    });
    if (isBonusOrder) {
      // Changes to the bonus also invalidate a sale payload being prepared for the ERP.
      const discountDifference = (saleDiscountCents - use.orderDiscountCents) / 100;
      await tx.salesOrder.update({
        where: { id: sale.id },
        data: {
          discountTotal: { increment: discountDifference },
          total: Math.max(0, saleNet - saleDiscountCents / 100),
          totalWithTax: 0, lastTaxSimulation: null, updatedAt: saleUpdatedAt,
        },
      });
    } else {
      orderDiscountCents = saleDiscountCents;
    }
  }

  const orderDiscount = orderDiscountCents / 100;
  await tx.salesOrder.update({
    where: { id: orderId },
    data: {
      subtotal,
      discountTotal: itemDiscount + orderDiscount,
      total: use ? Math.max(0, itemTotal - orderDiscount) : itemTotal,
      ...(use && {
        totalWithTax: 0, lastTaxSimulation: null,
        ...(!isBonusOrder && { updatedAt: saleUpdatedAt }),
      }),
    },
  });
  return items;
}
