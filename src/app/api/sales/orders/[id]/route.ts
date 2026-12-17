import { NextResponse } from 'next/server';
import { prisma } from '../../../../../lib/prisma';
import { canAccessOrder, shouldRestrictToLinkedClients } from '../../../../../lib/sales-order-access';
import { getServerSession } from 'next-auth';
import { authOptions } from '../../../../../lib/auth';
import { getPromotionalCampaignsForOrder } from '../../../../../lib/promotional-campaigns';
import { campaignOrderEditMessage, findCampaignOrderUse } from '../../../../../lib/sales-order-campaign-use';
import { canEditCampaignOrder } from '../../../../../lib/campaign-bonus';

async function ensureSalesOrderItemSdoPedColumn(): Promise<void> {
  const g = global as any;
  if (g.__salesOrderItemSdoPedEnsured) return;
  try {
    await prisma.$executeRawUnsafe('ALTER TABLE `salesorderitem` ADD COLUMN `sdoPed` FLOAT NOT NULL DEFAULT 0');
  } catch {}
  g.__salesOrderItemSdoPedEnsured = true;
}

function normalizeDoc(doc: string): string {
  return (doc || '').replace(/\D+/g, '');
}

function parsePositiveInt(raw: unknown): number | null {
  const s = String(raw ?? '').trim();
  const m = s.match(/^\d+/);
  if (!m) return null;
  const n = Number(m[0]);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.trunc(n);
}

async function resolveOrderKey(rawKey: string): Promise<{ id: number; customerDoc: string | null; clientId: number | null } | null> {
  const key = String(rawKey ?? '').trim();
  if (!key) return null;
  if (!/^[A-Za-z0-9-]+$/.test(key)) return null;

  const numeric = parsePositiveInt(key);
  if (numeric) {
    const byId = await prisma.salesOrder.findUnique({
      where: { id: numeric },
      select: { id: true, customerDoc: true, clientId: true },
    });
    if (byId) return byId;
  }

  const code = key.toUpperCase();
  if (code.length > 32) return null;
  const byCode = await prisma.salesOrder.findFirst({
    where: { code },
    select: { id: true, customerDoc: true, clientId: true },
  });
  return byCode;
}

export async function GET(_: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await ensureSalesOrderItemSdoPedColumn();
    const session = await getServerSession(authOptions);
    const userId = session?.user ? Number((session.user as any).id) : null;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const rawKey = String(params.id ?? '').trim();
    if (!rawKey) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });

    const orderKey = await resolveOrderKey(rawKey);
    if (!orderKey) {
      if (!/^[A-Za-z0-9-]+$/.test(rawKey) || rawKey.length > 32) {
        return NextResponse.json({ error: 'ID inválido' }, { status: 400 });
      }
      return NextResponse.json({ error: 'Pedido não encontrado' }, { status: 404 });
    }
    const id = Number(orderKey.id);

    if (await shouldRestrictToLinkedClients(userId)) {
      const ok = await canAccessOrder(userId, orderKey);
      if (!ok) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const order = await prisma.salesOrder.findUnique({
      where: { id },
      include: {
        entity: true,
        createdBy: { select: { doc: true } },
        orderType: { select: { codtipoped: true } },
        campaignUse: {
          include: {
            bonusOrder: { select: {
              id: true, code: true, status: true, erpOrderNumber: true,
              items: {
                orderBy: { id: 'asc' },
                select: {
                  id: true, inventoryItemId: true, name: true, sku: true, unit: true,
                  quantity: true, unitPrice: true, width: true, length: true, grammage: true,
                  inventoryItem: { select: { unitWeightKg: true, commercialFamily: { select: { priceBy: true } } } },
                },
              },
            } },
          },
        },
        campaignOrigin: { include: { order: { select: { id: true, code: true, status: true, erpOrderNumber: true } } } },
        items: {
          include: {
            inventoryItem: { include: { commercialFamily: true } }
          }
        }
      }
    });
    if (!order) return NextResponse.json({ error: 'Pedido não encontrado' }, { status: 404 });

    const promotionalCampaign = order.campaignUse || order.campaignOrigin
      ? null
      : await getPromotionalCampaignsForOrder(order);

    let history: any[] = [];
    try {
      history = await prisma.salesOrderStatusHistory.findMany({
        where: { orderId: id },
        orderBy: { changedAt: 'desc' },
        select: { id: true, status: true, changedAt: true, messages: true },
      });
    } catch {
      const base = await prisma.salesOrderStatusHistory.findMany({
        where: { orderId: id },
        orderBy: { changedAt: 'desc' },
        select: { id: true, status: true, changedAt: true },
      });
      history = base.map((h) => ({ ...h, messages: [] }));
    }

    const bonusPriceTableId = order.campaignUse?.bonusPriceTableId;
    const bonusPriceTable = bonusPriceTableId ? await prisma.priceTable.findUnique({
      where: { id: bonusPriceTableId },
      select: { nrtabpre: true, descricao: true },
    }) : null;
    return NextResponse.json({ ...order, statusHistory: history, promotionalCampaign, bonusPriceTable });
  } catch (err: any) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

export async function PATCH(request: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const session = await getServerSession(authOptions);
    const userId = session?.user ? Number((session.user as any).id) : null;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const rawKey = String(params.id ?? '').trim();
    if (!rawKey) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });

    const orderKey = await resolveOrderKey(rawKey);
    if (!orderKey) {
      if (!/^[A-Za-z0-9-]+$/.test(rawKey) || rawKey.length > 32) {
        return NextResponse.json({ error: 'ID inválido' }, { status: 400 });
      }
      return NextResponse.json({ error: 'Pedido não encontrado' }, { status: 404 });
    }

    const id = Number(orderKey.id);
    const orderExists = await prisma.salesOrder.findUnique({ where: { id }, select: { id: true, customerDoc: true, clientId: true, orderTypeId: true } });
    if (!orderExists) return NextResponse.json({ error: 'Pedido não encontrado' }, { status: 404 });

    if (await shouldRestrictToLinkedClients(userId)) {
      const ok = await canAccessOrder(userId, orderKey);
      if (!ok) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const body = await request.json();
    if (['customerName', 'customerDoc', 'clientId', 'orderTypeId', 'paymentTerms'].some(field => field in body) &&
        await findCampaignOrderUse(prisma, id)) {
      return NextResponse.json({ error: campaignOrderEditMessage }, { status: 409 });
    }
    const allowed: Record<string, any> = {};
    if (typeof body.status === 'string') {
      allowed.status = String(body.status);
      const s = allowed.status.trim().toUpperCase();
      if (s === 'OPEN' || s === 'ORÇAMENTO' || s === 'ORCAMENTO') {
        allowed.erpOrderNumber = null;
      }
    }
    if (typeof body.paymentTerms === 'string') {
      allowed.paymentTerms = String(body.paymentTerms);
    }
    if (typeof body.deliveryDate === 'string') {
      const v = body.deliveryDate.trim();
      allowed.deliveryDate = v ? new Date(v) : null;
    }
    if (typeof body.customerName === 'string') {
      allowed.customerName = String(body.customerName);
    }
    if (typeof body.customerDoc === 'string') {
      allowed.customerDoc = String(body.customerDoc);
    }
    if (typeof body.clientId === 'number') {
      allowed.clientId = Number.isFinite(body.clientId) ? Math.trunc(body.clientId) : null;
    }
    if (typeof body.orderTypeId === 'number') {
      allowed.orderTypeId = Number.isFinite(body.orderTypeId) && body.orderTypeId > 0 ? Math.trunc(body.orderTypeId) : null;
    }
    if (body.orderTypeId === null) {
      allowed.orderTypeId = null;
    }
    if (typeof body.triangularCustomerName === 'string') {
      allowed.triangularCustomerName = String(body.triangularCustomerName);
    }
    if (typeof body.triangularCustomerDoc === 'string') {
      allowed.triangularCustomerDoc = String(body.triangularCustomerDoc);
    }
    if (body.notes !== undefined) {
      const raw = body.notes == null ? null : String(body.notes);
      allowed.notes = raw == null ? null : String(raw).trim().slice(0, 255) || null;
    }
    if (typeof body.totalInvoiced === 'number') {
      allowed.totalInvoiced = Number(body.totalInvoiced);
    }

    if (Object.keys(allowed).length === 0) {
      return NextResponse.json({ error: 'Nada para atualizar' }, { status: 400 });
    }

    const effectiveClientId = typeof allowed.clientId === 'number' ? allowed.clientId : orderExists.clientId;
    const effectiveOrderTypeId =
      typeof allowed.orderTypeId === 'number' || allowed.orderTypeId === null
        ? allowed.orderTypeId
        : orderExists.orderTypeId;

    if (effectiveClientId) {
      const availableOrderTypesCount = await prisma.orderType.count({
        where: {
          priceTables: {
            some: {
              priceTable: {
                clients: { some: { clientId: effectiveClientId } },
                situacao: 1,
              },
            },
          },
          situacao: 1,
        },
      });
      const hasAvailableOrderTypes = availableOrderTypesCount > 0;
      if (hasAvailableOrderTypes && !effectiveOrderTypeId) {
        return NextResponse.json({ error: 'Tipo de pedido é obrigatório para este cliente' }, { status: 400 });
      }
      if (hasAvailableOrderTypes && effectiveOrderTypeId) {
        const allowed = await prisma.orderType.findFirst({
          where: {
            id: effectiveOrderTypeId,
            situacao: 1,
            priceTables: {
              some: {
                priceTable: {
                  clients: { some: { clientId: effectiveClientId } },
                  situacao: 1,
                },
              },
            },
          },
          select: { id: true },
        });
        if (!allowed?.id) {
          return NextResponse.json({ error: 'Tipo de pedido não permitido para este cliente' }, { status: 400 });
        }
      }
    }

    const updated = await prisma.salesOrder.update({
      where: { id },
      data: allowed,
      include: { items: { include: { inventoryItem: { include: { commercialFamily: true } } } } },
    });

    if (allowed.status) {
      const messages: any[] = Array.isArray(body?.messages) ? body.messages : [];
      // Remove existing history for this status to avoid duplication if that's the intent
      // or simply add new history. The previous logic was DELETE then INSERT.
      // Replicating logic using Prisma Client:
      await prisma.salesOrderStatusHistory.deleteMany({
        where: { orderId: id, status: allowed.status }
      });
      
      await prisma.salesOrderStatusHistory.create({
        data: {
          orderId: id,
          status: allowed.status,
          messages: messages // Prisma handles Json type automatically
        }
      });
    }
    return NextResponse.json(updated);
  } catch (err: any) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

export async function DELETE(_: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const session = await getServerSession(authOptions);
    const userId = session?.user ? Number((session.user as any).id) : null;
    if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const rawKey = String(params.id ?? '').trim();
    if (!rawKey) return NextResponse.json({ error: 'ID inválido' }, { status: 400 });

    const orderKey = await resolveOrderKey(rawKey);
    if (!orderKey) {
      if (!/^[A-Za-z0-9-]+$/.test(rawKey) || rawKey.length > 32) {
        return NextResponse.json({ error: 'ID inválido' }, { status: 400 });
      }
      return NextResponse.json({ error: 'Pedido não encontrado' }, { status: 404 });
    }
    const id = Number(orderKey.id);

    if (await shouldRestrictToLinkedClients(userId)) {
      const ok = await canAccessOrder(userId, orderKey);
      if (!ok) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const deleted = await prisma.$transaction(async tx => {
      const link = await findCampaignOrderUse(tx, id);
      const saleId = link?.orderId ?? id;
      const bonusId = link?.bonusOrderId ?? saleId;
      await tx.$queryRaw`SELECT id FROM salesorder WHERE id IN (${saleId}, ${bonusId}) ORDER BY id FOR UPDATE`;
      const use = link ? await findCampaignOrderUse(tx, id) : null;
      if (use) {
        const sale = await tx.salesOrder.findUnique({ where: { id: saleId }, select: { status: true, erpOrderNumber: true } });
        if (!sale || !canEditCampaignOrder(sale)) return 'O pedido de venda precisa estar em aberto para a exclusão.';
      }
      if (use?.bonusOrderId) {
        if (use.orderId === id) {
          return 'Exclua o pedido de bonificação vinculado antes de excluir a venda.';
        }
        const bonus = await tx.salesOrder.findUnique({
          where: { id: use.bonusOrderId },
          select: { status: true, erpOrderNumber: true },
        });
        if (!bonus || bonus.erpOrderNumber || !['OPEN', 'ORÇAMENTO', 'ORCAMENTO'].includes(bonus.status.trim().toUpperCase())) {
          return 'A bonificação já foi encaminhada e impede a exclusão.';
        }
        await tx.salesOrderCampaignUse.delete({ where: { orderId: use.orderId } });
        const removedDiscount = use.orderDiscountCents / 100;
        await tx.salesOrder.update({
          where: { id: saleId },
          data: { discountTotal: { decrement: removedDiscount }, total: { increment: removedDiscount }, totalWithTax: 0, lastTaxSimulation: null },
        });
      }
      await tx.salesOrderItem.deleteMany({ where: { orderId: id } });
      await tx.salesOrderInvoice.deleteMany({ where: { orderId: id } });
      await tx.salesOrderStatusHistory.deleteMany({ where: { orderId: id } });
      await tx.salesOrder.delete({ where: { id } });
      return null;
    }, { isolationLevel: 'ReadCommitted' });
    if (deleted) return NextResponse.json({ error: deleted }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
