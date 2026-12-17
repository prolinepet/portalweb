import { NextResponse } from 'next/server';
import { prisma } from '../../../lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '../../../lib/auth';
import { includesAnySearchText } from '../../../lib/text-search';
import { getPrimaryOrderPriceTable } from '../../../lib/order-price-table';
import { canAccessOrder, shouldRestrictToLinkedClients } from '../../../lib/sales-order-access';

async function hasUserInventoryItemPriceTable(): Promise<boolean> {
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ exists_count: bigint | number }>>(
      `SELECT COUNT(*) AS exists_count
       FROM INFORMATION_SCHEMA.TABLES
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'userinventoryitemprice'`
    );
    const count = Number(rows?.[0]?.exists_count ?? 0);
    return Number.isFinite(count) && count > 0;
  } catch {
    return false;
  }
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const clientIdParam = url.searchParams.get('clientId');
    const orderTypeIdParam = url.searchParams.get('orderTypeId');
    const customerDocParam = url.searchParams.get('customerDoc');
    const customerNameParam = url.searchParams.get('customerName');
    const qParam = url.searchParams.get('q');
    const idsParam = url.searchParams.get('ids');
    const bonusOrderIdParam = url.searchParams.get('bonusOrderId');
    const campaignOrderIdParam = url.searchParams.get('campaignOrderId');
    const onlyActive = ['1', 'true', 'yes', 'sim'].includes(String(url.searchParams.get('onlyActive') || '').toLowerCase());

    let filterClientId: number | null = null;
    const filterOrderTypeIdRaw = orderTypeIdParam ? Number(orderTypeIdParam) : null;
    const filterOrderTypeId =
      filterOrderTypeIdRaw && Number.isFinite(filterOrderTypeIdRaw) && filterOrderTypeIdRaw > 0 ? Math.trunc(filterOrderTypeIdRaw) : null;
    const filterIds: number[] = (idsParam || '')
      .split(',')
      .map((s) => Number(String(s).trim()))
      .filter((n) => Number.isFinite(n) && n > 0);

    let bonusPriceTableId: number | null = null;
    if (bonusOrderIdParam != null || campaignOrderIdParam != null) {
      const orderId = Number(campaignOrderIdParam ?? bonusOrderIdParam);
      if (!Number.isSafeInteger(orderId) || orderId <= 0) {
        return NextResponse.json({ error: 'Pedido de bonificação inválido.' }, { status: 400 });
      }
      const session = await getServerSession(authOptions);
      const userId = Number((session?.user as { id?: string } | undefined)?.id);
      if (!userId) return NextResponse.json({ error: 'Sessão expirada.' }, { status: 401 });
      const link = await prisma.salesOrderCampaignUse.findUnique({
        where: campaignOrderIdParam != null ? { orderId } : { bonusOrderId: orderId },
        select: { bonusItems: true, bonusPriceTableId: true, order: { select: { clientId: true, customerDoc: true } } },
      });
      if (!link?.bonusPriceTableId || (campaignOrderIdParam != null && !Array.isArray(link.bonusItems))) {
        return NextResponse.json([]);
      }
      if (await shouldRestrictToLinkedClients(userId) && !await canAccessOrder(userId, link.order)) {
        return NextResponse.json({ error: 'Sem acesso a este pedido.' }, { status: 403 });
      }
      bonusPriceTableId = link.bonusPriceTableId;
    } else if (clientIdParam) {
      filterClientId = Number(clientIdParam);
    } else if (customerDocParam) {
      const doc = customerDocParam.replace(/\D/g, '');
      const client = await prisma.client.findFirst({ where: { doc } });
      if (client) {
        filterClientId = client.id;
      } else {
        // Se foi passado documento mas não achou cliente, retorna vazio para não trazer todos os itens
        return NextResponse.json([]);
      }
    } else if (customerNameParam) {
      const name = customerNameParam.trim();
      const client = await prisma.client.findFirst({ where: { name: { equals: name } } });
      if (client) {
        filterClientId = client.id;
      } else {
         return NextResponse.json([]);
      }
    }

    if (filterClientId || bonusPriceTableId) {
      if ((filterClientId && filterOrderTypeId) || bonusPriceTableId) {
        const primaryPriceTableId = bonusPriceTableId ??
          (filterClientId && filterOrderTypeId ? await getPrimaryOrderPriceTable(filterClientId, filterOrderTypeId) : null);
        if (!primaryPriceTableId) return NextResponse.json([]);

        const rows = await prisma.priceTableItem.findMany({
          where: {
            priceTableId: primaryPriceTableId,
            ...(filterIds.length ? { inventoryItemId: { in: Array.from(new Set(filterIds)) } } : {}),
            ...(onlyActive && filterIds.length === 0 ? { inventoryItem: { is: { active: true } } } : {}),
          },
          select: {
            inventoryItemId: true,
            priceTableId: true,
            unitPrice: true,
            priceTable: { select: { id: true, nrtabpre: true, descricao: true } },
            inventoryItem: {
              select: {
                id: true,
                name: true,
                sku: true,
                active: true,
                unit: true,
                unitWeightKg: true,
                width: true,
                length: true,
                grammage: true,
                commercialFamilyId: true,
                thumbnailMime: true,
                commercialFamily: { select: { id: true, description: true, erpCode: true, priceBy: true } },
              },
            },
          },
        });

        const byInvId = new Map<number, { item: any; unitPrice: number; priceTable: any | null }>();
        for (const r of rows) {
          const invId = Number(r.inventoryItemId);
          if (!Number.isFinite(invId) || invId <= 0) continue;
          byInvId.set(invId, {
            item: r.inventoryItem,
            unitPrice: Number(r.unitPrice ?? 0),
            priceTable: (r as any)?.priceTable ?? null,
          });
        }

        let items = Array.from(byInvId.values())
          .filter((x) => x.item)
          .map((x) => ({ ...x.item, unitPrice: x.unitPrice, priceTable: x.priceTable }));

        if (qParam) {
          const lower = qParam.toLowerCase();
          items = items.filter((it: any) =>
            String(it?.name || '').toLowerCase().includes(lower) || String(it?.sku || '').toLowerCase().includes(lower)
          );
        }

        return NextResponse.json(items);
      }

      if (!filterClientId) return NextResponse.json([]);
      const links = await prisma.clientItem.findMany({
        where: {
          clientId: filterClientId,
          allowed: true,
          ...(filterIds.length ? { inventoryItemId: { in: Array.from(new Set(filterIds)) } } : {}),
          ...(onlyActive && filterIds.length === 0 ? { inventoryItem: { is: { active: true } } } : {}),
        },
        select: {
          unitPrice: true,
          inventoryItem: {
            select: {
              id: true,
              name: true,
              sku: true,
              active: true,
              unit: true,
              unitWeightKg: true,
              width: true,
              length: true,
              grammage: true,
              commercialFamilyId: true,
              thumbnailMime: true,
              commercialFamily: { select: { id: true, description: true } },
            },
          },
        },
      });
      
      let items = links.map(l => ({
        ...l.inventoryItem,
        unitPrice: l.unitPrice
      }));
      
      if (qParam) {
        const lower = qParam.toLowerCase();
        items = items.filter(it => 
          it.name.toLowerCase().includes(lower) || 
          (it.sku && it.sku.toLowerCase().includes(lower))
        );
      }
      return NextResponse.json(items);
    }

    const modsParam = url.searchParams.get('moduleIds');
    const selectedModuleIds = (modsParam || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);

    if (selectedModuleIds.length > 0) {
      const session = await getServerSession(authOptions);
      const activeEntityId: number | null = (session as any)?.activeEntityId ?? null;
      if (!activeEntityId) return NextResponse.json([]);

      const ems = await prisma.entityModule.findMany({
        where: { entityId: activeEntityId, moduleId: { in: selectedModuleIds } },
        select: { id: true },
      });
      const emIds = ems.map((e) => e.id);
      if (emIds.length === 0) return NextResponse.json([]);

      const links = await prisma.entityModuleItem.findMany({
        where: { entityModuleId: { in: emIds }, allowed: true },
        select: { inventoryItemId: true },
      });
      const itemIds = Array.from(new Set(links.map((l) => l.inventoryItemId)));
      if (itemIds.length === 0) return NextResponse.json([]);

      const items = await prisma.inventoryItem.findMany({
        where: {
          id: { in: itemIds },
          ...(onlyActive && filterIds.length === 0 ? { active: true } : {}),
        },
        select: {
          id: true,
          name: true,
          sku: true,
          active: true,
          unit: true,
          unitWeightKg: true,
          width: true,
          length: true,
          grammage: true,
          commercialFamilyId: true,
          thumbnailMime: true,
          commercialFamily: { select: { id: true, description: true } },
        },
      });
      return NextResponse.json(items);
    }

    const where: any = {};
    if (onlyActive && filterIds.length === 0) {
      where.active = true;
    }
    const items = await prisma.inventoryItem.findMany({
      where,
      select: {
        id: true,
        name: true,
        sku: true,
        active: true,
        unit: true,
        unitWeightKg: true,
        width: true,
        length: true,
        grammage: true,
        commercialFamilyId: true,
        thumbnailMime: true,
        commercialFamily: { select: { id: true, description: true } },
      },
    });
    return NextResponse.json(
      qParam ? items.filter((item) => includesAnySearchText([item.name, item.sku], qParam)) : items
    );
  } catch (err: any) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const body = await request.json();
  const data: any = { name: String(body.name || '').trim() };
  if (body.sku !== undefined) data.sku = String(body.sku || '').trim();
  if (body.active !== undefined) data.active = Boolean(body.active);
  if (body.unit !== undefined) data.unit = String(body.unit || '').trim();
  if (body.quantity !== undefined) data.quantity = Number(body.quantity);
  if (body.minStock !== undefined) data.minStock = Number(body.minStock);
  if (body.unitWeightKg !== undefined) {
    const raw = String(body.unitWeightKg ?? '').trim();
    const n = raw === '' ? NaN : Number(raw.replace(',', '.'));
    data.unitWeightKg = Number.isFinite(n) ? n : null;
  }
  if (body.width !== undefined) data.width = Number(body.width);
  if (body.length !== undefined) data.length = Number(body.length);
  if (body.grammage !== undefined) data.grammage = Number(body.grammage);
  if (body.commercialFamilyId !== undefined) {
    const cfidNum = Number(body.commercialFamilyId);
    if (Number.isFinite(cfidNum) && cfidNum > 0) {
      const exists = await prisma.commercialFamily.findUnique({ where: { id: cfidNum } });
      data.commercialFamilyId = exists ? cfidNum : null;
    } else {
      data.commercialFamilyId = null;
    }
  }
  const created = await prisma.inventoryItem.create({ data });
  return NextResponse.json(created, { status: 201 });
}

export async function DELETE(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const ids: number[] = Array.isArray(body?.ids) ? body.ids.map((n: any) => Number(n)).filter((n) => Number.isFinite(n) && n > 0) : [];
    if (ids.length === 0) return NextResponse.json({ error: 'IDs obrigatórios' }, { status: 400 });
    const blockedRows = await prisma.salesOrderItem.findMany({
      where: { inventoryItemId: { in: ids } },
      select: { inventoryItemId: true },
      distinct: ['inventoryItemId'],
    });
    const blockedIds = new Set<number>(blockedRows.map((r) => Number(r.inventoryItemId)).filter((n) => Number.isFinite(n) && n > 0));
    const deletableIds = ids.filter((id) => !blockedIds.has(id));

    const hasUserPriceTable = await hasUserInventoryItemPriceTable();

    const result = await prisma.$transaction(async (tx) => {
      if (deletableIds.length > 0) {
        await tx.entityModuleItem.deleteMany({ where: { inventoryItemId: { in: deletableIds } } });
        await tx.clientItem.deleteMany({ where: { inventoryItemId: { in: deletableIds } } });
        await tx.clientCartItem.deleteMany({ where: { inventoryItemId: { in: deletableIds } } });
        await tx.priceTableItem.deleteMany({ where: { inventoryItemId: { in: deletableIds } } });
        if (hasUserPriceTable) {
          await tx.userInventoryItemPrice.deleteMany({ where: { inventoryItemId: { in: deletableIds } } });
        }
      }
      return tx.inventoryItem.deleteMany({ where: { id: { in: deletableIds } } });
    });

    const skipped = ids
      .filter((id) => blockedIds.has(id))
      .map((id) => ({ id, reason: 'Item possui pedido(s) vinculado(s)' }));

    return NextResponse.json({ deleted: result.count, skipped });
  } catch (err: any) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
