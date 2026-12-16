import { NextResponse } from 'next/server';
import { prisma } from '../../../../../../lib/prisma';
import { getOrderItemEditorId, lockOrderForItemEdit, OrderItemEditError, recalculateOrderAfterItemEdit } from '../../../../../../lib/sales-order-item-edit';

async function ensureSalesOrderItemSdoPedColumn(): Promise<void> {
  const g = global as any;
  if (g.__salesOrderItemSdoPedEnsured) return;
  try {
    await prisma.$executeRawUnsafe('ALTER TABLE `salesorderitem` ADD COLUMN `sdoPed` FLOAT NOT NULL DEFAULT 0');
  } catch {}
  g.__salesOrderItemSdoPedEnsured = true;
}

function parseIdParam(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.trunc(n);
}

export async function GET(request: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await ensureSalesOrderItemSdoPedColumn();
    const id = parseIdParam(params.id);
    if (!id) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });
    const item = await prisma.salesOrderItem.findUnique({
      where: { id },
      include: { inventoryItem: true }
    });
    if (!item) return NextResponse.json({ error: 'Item não encontrado' }, { status: 404 });
    return NextResponse.json(item);
  } catch (err: any) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

export async function PATCH(request: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await ensureSalesOrderItemSdoPedColumn();
    const id = parseIdParam(params.id);
    if (!id) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });
    const userId = await getOrderItemEditorId();
    const body = await request.json();
    const allowed: Record<string, any> = {};
    if (body.quantity !== undefined) allowed.quantity = Number(body.quantity);
    if (body.width !== undefined) allowed.width = Number(body.width);
    if (body.length !== undefined) allowed.length = Number(body.length);
    if (body.grammage !== undefined) allowed.grammage = Number(body.grammage);
    if (body.diameter !== undefined) allowed.diameter = Number(body.diameter);
    if (body.tube !== undefined) allowed.tube = Number(body.tube);
    if (body.discountPct !== undefined) allowed.discountPct = Number(body.discountPct);
    if (body.discountValue !== undefined) allowed.discountValue = Number(body.discountValue);
    if (body.unitPrice !== undefined) allowed.unitPrice = Number(body.unitPrice);
    if (body.clientOrderNumber !== undefined) allowed.clientOrderNumber = String(body.clientOrderNumber);
    if (body.clientOrderItemNumber !== undefined) allowed.clientOrderItemNumber = Number(body.clientOrderItemNumber);
    if (body.itemDeliveryDate !== undefined) allowed.itemDeliveryDate = body.itemDeliveryDate ? new Date(body.itemDeliveryDate) : null;
    if (body.internalResin !== undefined) allowed.internalResin = Boolean(body.internalResin);
    if (body.externalResin !== undefined) allowed.externalResin = Boolean(body.externalResin);
    if (body.creases !== undefined) allowed.creases = body.creases;

    const keys = Object.keys(allowed);
    if (keys.length === 0) return NextResponse.json({ error: 'Nada para atualizar' }, { status: 400 });

    const updated = await prisma.$transaction(async tx => {
      const original = await tx.salesOrderItem.findUnique({ where: { id }, select: { orderId: true } });
      if (!original) return null;
      const edit = await lockOrderForItemEdit(tx, original.orderId, userId);
      const existing = await tx.salesOrderItem.findUnique({ where: { id } });
      if (!existing) return null;
      if (edit.sale.campaignUse && 'unitPrice' in allowed && allowed.unitPrice !== existing.unitPrice) {
        throw new OrderItemEditError('O preço do item vem da tabela do pedido.', 400);
      }
      if (edit.isBonusOrder && (!Number.isSafeInteger(allowed.quantity) || allowed.quantity < 1)) {
        throw new OrderItemEditError('Informe uma quantidade inteira positiva para o item bonificado.', 400);
      }
      await tx.salesOrderItem.update({
        where: { id },
        data: edit.isBonusOrder ? { quantity: allowed.quantity } : allowed,
      });
      const items = await recalculateOrderAfterItemEdit(tx, edit);
      const saved = await tx.salesOrderItem.findUniqueOrThrow({ where: { id } });
      const commercialFamilyId = items.find(item => item.id === id)?.inventoryItem?.commercialFamilyId ?? null;
      return { ...saved, commercialFamilyId };
    }, { isolationLevel: 'ReadCommitted' });
    if (!updated) return NextResponse.json({ error: 'Item não encontrado' }, { status: 404 });
    return NextResponse.json(updated);
  } catch (err: any) {
    if (err instanceof OrderItemEditError) return NextResponse.json({ error: err.message }, { status: err.status });
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

export async function DELETE(request: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await ensureSalesOrderItemSdoPedColumn();
    const id = parseIdParam(params.id);
    if (!id) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });
    const userId = await getOrderItemEditorId();

    await prisma.$transaction(async tx => {
      const item = await tx.salesOrderItem.findUnique({ where: { id }, select: { orderId: true } });
      if (!item) throw new OrderItemEditError('Item não encontrado', 404);
      const edit = await lockOrderForItemEdit(tx, item.orderId, userId);
      const deleted = await tx.salesOrderItem.deleteMany({ where: { id, orderId: item.orderId } });
      if (!deleted.count) throw new OrderItemEditError('Item não encontrado', 404);
      await recalculateOrderAfterItemEdit(tx, edit);
    }, { isolationLevel: 'ReadCommitted' });

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    if (err instanceof OrderItemEditError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('Erro ao excluir item:', err);
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
