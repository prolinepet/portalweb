import { NextResponse } from 'next/server';
import { prisma } from '../../../../../lib/prisma';
import { duplicateOrderItemMessage, hasOrderItem } from '../../../../../lib/sales-order-item-duplicates';
import { getOrderItemEditorId, lockOrderForItemEdit, OrderItemEditError, recalculateOrderAfterItemEdit } from '../../../../../lib/sales-order-item-edit';

async function ensureSalesOrderItemSdoPedColumn(): Promise<void> {
  const g = global as any;
  if (g.__salesOrderItemSdoPedEnsured) return;
  try {
    await prisma.$executeRawUnsafe('ALTER TABLE `salesorderitem` ADD COLUMN `sdoPed` FLOAT NOT NULL DEFAULT 0');
  } catch {}
  g.__salesOrderItemSdoPedEnsured = true;
}

export async function POST(request: Request) {
  try {
    await ensureSalesOrderItemSdoPedColumn();
    const userId = await getOrderItemEditorId();
    const body = await request.json();
    const orderId = Number(body.orderId);
    if (!Number.isSafeInteger(orderId) || orderId <= 0) return NextResponse.json({ error: 'orderId obrigatório' }, { status: 400 });

    const payload: Record<string, any> = {};
    if (body.inventoryItemId !== undefined) payload.inventoryItemId = Number(body.inventoryItemId) || null;
    if (body.sku !== undefined) payload.sku = String(body.sku || '').trim() || null;
    payload.name = String(body.name || 'Produto');
    payload.quantity = Number(body.quantity || 1);
    payload.unit = body.unit ? String(body.unit) : null;
    payload.unitPrice = Number(body.unitPrice || 0);
    payload.discountPct = Number(body.discountPct || 0);
    payload.discountValue = Number(body.discountValue || 0);
    if (body.width !== undefined) payload.width = Number(body.width || 0);
    if (body.length !== undefined) payload.length = Number(body.length || 0);
    if (body.grammage !== undefined) payload.grammage = Number(body.grammage || 0);
    if (body.diameter !== undefined) payload.diameter = Number(body.diameter || 0);
    if (body.tube !== undefined) payload.tube = Number(body.tube || 0);

    if (payload.inventoryItemId) {
      const invItem = await prisma.inventoryItem.findUnique({
        where: { id: payload.inventoryItemId },
        select: {
          sku: true,
          width: true,
          length: true,
          grammage: true,
        },
      });
      if (invItem) {
        payload.sku ??= invItem.sku;
        if (payload.width === undefined) payload.width = invItem.width;
        if (payload.length === undefined) payload.length = invItem.length;
        if (payload.grammage === undefined) payload.grammage = invItem.grammage;
      }
    }

    const created = await prisma.$transaction(async tx => {
      const edit = await lockOrderForItemEdit(tx, orderId, userId);
      if (edit.isBonusOrder) {
        throw new OrderItemEditError('Ajuste a quantidade ou remova os itens já escolhidos para a bonificação.');
      }
      if (edit.sale.campaignUse) {
        const price = payload.inventoryItemId && await tx.priceTableItem.findFirst({
          where: {
            priceTableId: edit.sale.campaignUse.salePriceTableId,
            inventoryItemId: payload.inventoryItemId,
            inventoryItem: { active: true },
          },
          select: { unitPrice: true },
        });
        if (!price || price.unitPrice !== payload.unitPrice) {
          throw new OrderItemEditError('Confira o preço do item na tabela da venda.', 400);
        }
      }
      const existingItems = await tx.salesOrderItem.findMany({
        where: { orderId },
        include: { inventoryItem: { select: { id: true, sku: true } } },
      });
      if (hasOrderItem(existingItems, { inventoryItemId: payload.inventoryItemId, sku: payload.sku })) {
        return null;
      }

      const item = await tx.salesOrderItem.create({
        data: {
          orderId,
          inventoryItemId: payload.inventoryItemId ?? null,
          sku: payload.sku ?? null,
          name: payload.name,
          quantity: payload.quantity,
          unit: payload.unit ?? null,
          unitPrice: payload.unitPrice,
          discountPct: payload.discountPct,
          discountValue: payload.discountValue,
          width: payload.width ?? null,
          length: payload.length ?? null,
          grammage: payload.grammage ?? null,
          diameter: payload.diameter ?? null,
          tube: payload.tube ?? null,
        },
      });

      await recalculateOrderAfterItemEdit(tx, edit);
      return tx.salesOrderItem.findUniqueOrThrow({ where: { id: item.id } });
    }, { isolationLevel: 'ReadCommitted' });

    if (!created) return NextResponse.json({ error: duplicateOrderItemMessage }, { status: 409 });
    return NextResponse.json(created, { status: 201 });
  } catch (err: any) {
    if (err instanceof OrderItemEditError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
