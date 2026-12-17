import { NextResponse } from 'next/server';
import { prisma } from '../../../../lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '../../../../lib/auth';
import { duplicateOrderItemMessage, hasDuplicateOrderItems } from '../../../../lib/sales-order-item-duplicates';
import { campaignDiscountCents, moneyCents } from '../../../../lib/campaign-bonus';
import { getPromotionalCampaignsForOrder } from '../../../../lib/promotional-campaigns';
import { getPrimaryOrderPriceTable } from '../../../../lib/order-price-table';
import { getCampaignBonusOrderItems } from '../../../../lib/sales-order-campaign-use';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function ensureSalesOrderItemSdoPedColumn(): Promise<void> {
  const g = global as any;
  if (g.__salesOrderItemSdoPedEnsured) return;
  try {
    await prisma.$executeRawUnsafe('ALTER TABLE `salesorderitem` ADD COLUMN `sdoPed` FLOAT NOT NULL DEFAULT 0');
  } catch {}
  g.__salesOrderItemSdoPedEnsured = true;
}

async function ensureUserAbbrevNameColumn(): Promise<void> {
  const g = global as any;
  if (g.__abbrevNameEnsured) return;
  try {
    await prisma.$executeRawUnsafe('ALTER TABLE `user` ADD COLUMN `abbrevName` CHAR(20) NULL');
  } catch {}
  g.__abbrevNameEnsured = true;
}

function normalizeDoc(doc: string): string {
  return (doc || '').replace(/\D+/g, '');
}

const SALES_ORDER_CODE_PREFIX = 'PV';
const SALES_ORDER_CODE_WIDTH = 6;

function formatSalesOrderCode(seq: number): string {
  if (!Number.isFinite(seq) || seq <= 0) throw new Error('Sequência inválida para número do pedido');
  if (seq > 10 ** SALES_ORDER_CODE_WIDTH - 1) throw new Error('Limite de numeração de pedido atingido');
  return `${SALES_ORDER_CODE_PREFIX}${String(seq).padStart(SALES_ORDER_CODE_WIDTH, '0')}`;
}

async function generateNextSalesOrderCode(db: any): Promise<string> {
  const rows = await db.salesOrder.findMany({
    orderBy: { code: 'desc' },
    select: { code: true },
    take: 200,
  });

  const lastCode =
    rows.find((row: { code?: string | null }) => typeof row?.code === 'string' && row.code.startsWith(SALES_ORDER_CODE_PREFIX))?.code || '';
  const suffix = lastCode.startsWith(SALES_ORDER_CODE_PREFIX) ? lastCode.slice(SALES_ORDER_CODE_PREFIX.length) : '';
  const lastSeq = /^\d+$/.test(suffix) ? Number.parseInt(suffix, 10) : 0;
  return formatSalesOrderCode(lastSeq + 1);
}

function isUniqueSalesOrderCodeError(err: any): boolean {
  const code = err?.code;
  if (code === 'P2002') {
    const target = err?.meta?.target;
    if (Array.isArray(target)) return target.includes('code');
    if (typeof target === 'string') return target.includes('code');
    return true;
  }
  const msg = String(err?.message || err || '');
  return msg.toLowerCase().includes('duplicate') && msg.toLowerCase().includes('code');
}

async function resolveEntityIdFromDoc(raw: unknown): Promise<number | undefined> {
  const doc = typeof raw === 'string' ? normalizeDoc(raw) : '';
  if (!doc) return undefined;
  const direct = await prisma.entity.findFirst({ where: { cnpj: doc }, select: { id: true } }).catch(() => null);
  if (direct?.id) return Number(direct.id);
  const candidates = await prisma.entity.findMany({ select: { id: true, cnpj: true } }).catch(() => []);
  const match = (candidates || []).find((e: any) => normalizeDoc(String(e?.cnpj || '')) === doc);
  const id = match?.id;
  return id ? Number(id) : undefined;
}

function computeWeightKg(it: { width?: number | null; length?: number | null; grammage?: number | null; quantity?: number | null }, unitWeightKg?: number | null): number {
  const q = Number(it.quantity ?? 0);
  const uw = Number(unitWeightKg ?? 0);
  if (Number.isFinite(uw) && uw > 0 && Number.isFinite(q) && q > 0) return uw * q;

  const w = Number(it.width ?? 0);
  const l = Number(it.length ?? 0);
  const g = Number(it.grammage ?? 0);
  if (w > 0 && l > 0 && g > 0 && q > 0) {
    const areaM2 = (l / 1000) * (w / 1000);
    const weightKg = (areaM2 * g * q) / 1000;
    return weightKg;
  }
  return 0;
}

function lineBase(
  it: { quantity?: number | null; unitPrice?: number | null; width?: number | null; length?: number | null; grammage?: number | null },
  priceBy?: string | null,
  unitWeightKg?: number | null
): number {
  const qty = Number(it.quantity ?? 0);
  const price = Number(it.unitPrice ?? 0);
  const pb = String(priceBy || '').trim().toUpperCase();
  if (pb === 'WEIGHT' || pb === 'PESO') return computeWeightKg(it, unitWeightKg) * price;
  return qty * price;
}

export async function GET(request: Request) {
  try {
    await ensureSalesOrderItemSdoPedColumn();
    await ensureUserAbbrevNameColumn();
    const session = await getServerSession(authOptions);
    const userId = session?.user ? Number((session.user as any).id) : null;
    if (!userId) return NextResponse.json([]);

    const url = new URL(request.url);
    const requestedDocRaw = url.searchParams.get('doc');
    const requestedDoc = requestedDocRaw ? normalizeDoc(requestedDocRaw) : undefined;

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { salesRepAdmin: true, isSalesAdmin: true } });
    const hasLinks = Boolean(await prisma.userClientRep.findFirst({ where: { userId }, select: { id: true } }));
    const shouldRestrict = !Boolean(user?.isSalesAdmin) && (Boolean(user?.salesRepAdmin) || hasLinks);

    let where: any = requestedDoc ? { customerDoc: requestedDoc } : undefined;

    if (shouldRestrict) {
      const links = await prisma.userClientRep.findMany({
        where: { userId },
        select: { client: { select: { doc: true } } }
      });
      const allowedDocs = Array.from(
        new Set(
          links
            .map((l) => normalizeDoc(String(l.client?.doc || '')))
            .filter((d) => d.length > 0)
        )
      );

      if (allowedDocs.length === 0) return NextResponse.json([]);

      if (requestedDoc) {
        if (!allowedDocs.includes(requestedDoc)) return NextResponse.json([]);
        where = { customerDoc: requestedDoc };
      } else {
        where = { customerDoc: { in: allowedDocs } };
      }
    }

    const data = await prisma.salesOrder.findMany({
      where,
      include: {
        entity: { select: { name: true } },
        createdBy: { select: { abbrevName: true, name: true } },
        client: {
          select: {
            id: true,
            clientCode: true,
            abbrevName: true,
            name: true,
            reps: {
              select: {
                user: { select: { id: true, abbrevName: true, name: true } },
              },
            },
          },
        },
        orderType: { select: { id: true, codtipoped: true, kind: true, descricao: true } },
        items: {
          include: {
            inventoryItem: {
              include: { commercialFamily: true }
            }
          }
        }
      },
      orderBy: { createdAt: 'desc' }
    });
    const normalized = (Array.isArray(data) ? data : []).map((order: any) => {
      const reps = Array.isArray(order?.client?.reps) ? order.client.reps : [];
      const firstRep = reps
        .map((r: any) => r?.user)
        .find((u: any) => Number.isFinite(Number(u?.id)) && Number(u.id) > 0);
      const representativeName =
        String(firstRep?.abbrevName || '').trim() ||
        String(firstRep?.name || '').trim() ||
        String(order?.createdBy?.abbrevName || '').trim() ||
        String(order?.createdBy?.name || '').trim() ||
        null;

      return {
        ...order,
        representativeName,
      };
    });
    const res = NextResponse.json(normalized);
    res.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    return res;
  } catch (err: any) {
    const message = err?.message || 'Erro ao listar pedidos';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    await ensureSalesOrderItemSdoPedColumn();
    const body = await request.json();
    const session = await getServerSession(authOptions);
    const createdById = session?.user ? Number((session.user as any).id) : undefined;
    const campaignUse = body?.campaignUse;
    const campaignRequestId = campaignUse?.requestId;
    if (campaignUse != null && (!createdById || !/^[a-f0-9]{32}$/.test(String(campaignRequestId ?? '')))) {
      return NextResponse.json({ error: 'Solicitação de campanha inválida.' }, { status: 400 });
    }
    async function existingCampaignOrder() {
      if (!campaignRequestId || !createdById) return null;
      const saved = await prisma.salesOrderCampaignUse.findUnique({
        where: { requestId: campaignRequestId },
        select: { orderId: true, order: { select: { createdById: true } }, bonusOrder: { select: { id: true, code: true } } },
      });
      return saved?.order.createdById === createdById ? { id: saved.orderId, bonusOrder: saved.bonusOrder } : null;
    }
    if (campaignUse != null) {
      const saved = await existingCampaignOrder();
      if (saved) return NextResponse.json(saved, { status: 201 });
    }

    const bonusFromOrderIdRaw = (body as any)?.bonusFromOrderId;
    const bonusOrderTypeIdRaw = (body as any)?.bonusOrderTypeId;
    const bonusPercentRaw = (body as any)?.bonusPercent;
    const isBonusRequest = bonusFromOrderIdRaw != null || bonusOrderTypeIdRaw != null || bonusPercentRaw != null;
    if (isBonusRequest) {
      const baseOrderId = Number(bonusFromOrderIdRaw);
      const bonusOrderTypeId = Number(bonusOrderTypeIdRaw);
      const percent =
        typeof bonusPercentRaw === 'string'
          ? Number(String(bonusPercentRaw).trim().replace(',', '.'))
          : Number(bonusPercentRaw);

      if (!Number.isFinite(baseOrderId) || baseOrderId <= 0) {
        return NextResponse.json({ error: 'Pedido base inválido' }, { status: 400 });
      }
      if (!Number.isFinite(bonusOrderTypeId) || bonusOrderTypeId <= 0) {
        return NextResponse.json({ error: 'Tipo de pedido (bonificação) inválido' }, { status: 400 });
      }
      if (!Number.isFinite(percent) || percent <= 0) {
        return NextResponse.json({ error: 'Percentual inválido' }, { status: 400 });
      }

      const base = await prisma.salesOrder.findUnique({
        where: { id: Math.trunc(baseOrderId) },
        select: {
          id: true,
          code: true,
          customerName: true,
          customerDoc: true,
          clientId: true,
          entityId: true,
          items: {
            select: {
              inventoryItemId: true,
              sku: true,
              name: true,
              quantity: true,
              unit: true,
              width: true,
              length: true,
              grammage: true,
              diameter: true,
              tube: true,
              weightKg: true,
              creases: true,
              clientOrderNumber: true,
              clientOrderItemNumber: true,
              itemDeliveryDate: true,
              internalResin: true,
              externalResin: true,
            },
          },
          client: { select: { id: true, name: true, doc: true } },
        },
      });
      if (!base) return NextResponse.json({ error: 'Pedido base não encontrado' }, { status: 404 });

      const clientId = Number((base as any)?.clientId ?? (base as any)?.client?.id);
      if (!Number.isFinite(clientId) || clientId <= 0) {
        return NextResponse.json({ error: 'Pedido base sem cliente vinculado' }, { status: 400 });
      }

      const allowedOrderType = await prisma.orderType.findFirst({
        where: {
          id: Math.trunc(bonusOrderTypeId),
          situacao: 1,
          kind: 'BONIFICACAO',
          priceTables: {
            some: {
              priceTable: {
                clients: { some: { clientId: Math.trunc(clientId) } },
                situacao: 1,
              },
            },
          },
        },
        select: { id: true },
      });
      if (!allowedOrderType?.id) {
        return NextResponse.json({ error: 'Tipo de pedido de bonificação não permitido para este cliente' }, { status: 400 });
      }

      const [clientLinks, typeLinks] = await Promise.all([
        prisma.clientPriceTable.findMany({
          where: { clientId: Math.trunc(clientId) },
          select: { priceTableId: true },
        }),
        prisma.orderTypePriceTable.findMany({
          where: { orderTypeId: Math.trunc(bonusOrderTypeId) },
          select: { priceTableId: true },
        }),
      ]);
      const clientPtIds = new Set(clientLinks.map((l) => Number(l.priceTableId)));
      const allowedPtIds = Array.from(new Set(typeLinks.map((l) => Number(l.priceTableId)).filter((id) => clientPtIds.has(id)))).filter(
        (n) => Number.isFinite(n) && n > 0
      );
      if (allowedPtIds.length === 0) {
        return NextResponse.json({ error: 'Nenhuma tabela de preço disponível para o tipo de bonificação' }, { status: 400 });
      }

      const baseItems = Array.isArray((base as any)?.items) ? ((base as any).items as any[]) : [];
      const invIds = Array.from(
        new Set(
          baseItems
            .map((it) => Number(it?.inventoryItemId))
            .filter((n) => Number.isFinite(n) && n > 0)
            .map((n) => Math.trunc(n))
        )
      );
      if (invIds.length === 0) {
        return NextResponse.json({ error: 'Pedido base sem itens bonificáveis' }, { status: 400 });
      }

      const invMap = new Map<number, { priceBy?: string | null; unitWeightKg?: number | null }>();
      const invInfo = await prisma.inventoryItem.findMany({
        where: { id: { in: invIds } },
        select: { id: true, unitWeightKg: true, commercialFamily: { select: { priceBy: true } } },
      });
      for (const it of invInfo) {
        const id = Number(it.id);
        if (!Number.isFinite(id) || id <= 0) continue;
        invMap.set(id, {
          priceBy: it.commercialFamily?.priceBy != null ? String(it.commercialFamily.priceBy) : null,
          unitWeightKg: it.unitWeightKg != null ? Number(it.unitWeightKg) : null,
        });
      }

      const ptRows = await prisma.priceTableItem.findMany({
        where: { priceTableId: { in: allowedPtIds }, inventoryItemId: { in: invIds } },
        select: { inventoryItemId: true, priceTableId: true, unitPrice: true },
      });
      const priceByInvId = new Map<number, { unitPrice: number; priceTableId: number }>();
      for (const r of ptRows) {
        const invId = Number((r as any)?.inventoryItemId);
        if (!Number.isFinite(invId) || invId <= 0) continue;
        const unitPrice = Number((r as any)?.unitPrice ?? 0);
        const ptId = Number((r as any)?.priceTableId ?? 0);
        const existing = priceByInvId.get(invId);
        const exPtId = Number(existing?.priceTableId ?? 0);
        const shouldReplace =
          !existing ||
          unitPrice < existing.unitPrice ||
          (unitPrice === existing.unitPrice &&
            Number.isFinite(ptId) &&
            ptId > 0 &&
            (!Number.isFinite(exPtId) || exPtId <= 0 || ptId < exPtId));
        if (shouldReplace) priceByInvId.set(invId, { unitPrice, priceTableId: ptId });
      }

      const missingPriceSkus = baseItems
        .filter((it) => {
          const invId = Number(it?.inventoryItemId);
          if (!Number.isFinite(invId) || invId <= 0) return true;
          return !priceByInvId.has(Math.trunc(invId));
        })
        .slice(0, 12)
        .map((it) => String(it?.sku || it?.name || 'Item'));
      if (missingPriceSkus.length > 0) {
        return NextResponse.json(
          { error: `Sem preço na tabela do tipo de bonificação para: ${missingPriceSkus.join(', ')}` },
          { status: 400 }
        );
      }

      const normalizedItems = baseItems
        .map((it) => {
          const baseQty = Number(it?.quantity ?? 0);
          const invId = Number(it?.inventoryItemId);
          if (!Number.isFinite(baseQty) || baseQty <= 0) return null;
          if (!Number.isFinite(invId) || invId <= 0) return null;
          const newQty = Math.trunc((baseQty * percent) / 100);
          if (!Number.isFinite(newQty) || newQty <= 0) return null;
          const price = Number(priceByInvId.get(Math.trunc(invId))?.unitPrice ?? 0);

          const invInfo = invMap.get(Math.trunc(invId));
          const priceBy = invInfo?.priceBy ?? null;
          const unitWeightKg = invInfo?.unitWeightKg ?? null;

          const baseLine = lineBase(
            {
              quantity: newQty,
              unitPrice: price,
              width: it?.width != null ? Number(it.width) : undefined,
              length: it?.length != null ? Number(it.length) : undefined,
              grammage: it?.grammage != null ? Number(it.grammage) : undefined,
            },
            priceBy,
            unitWeightKg
          );
          return {
            inventoryItemId: Math.trunc(invId),
            sku: it?.sku || undefined,
            name: String(it?.name || 'Produto'),
            quantity: Math.trunc(newQty),
            unit: it?.unit || undefined,
            unitPrice: price,
            discountPct: 0,
            discountValue: 0,
            width: it?.width != null ? Number(it.width) : undefined,
            length: it?.length != null ? Number(it.length) : undefined,
            grammage: it?.grammage != null ? Number(it.grammage) : undefined,
            diameter: it?.diameter != null ? Number(it.diameter) : undefined,
            tube: it?.tube != null ? Number(it.tube) : undefined,
            weightKg: it?.weightKg != null ? Number(it.weightKg) : undefined,
            creases: it?.creases !== undefined ? it.creases : undefined,
            clientOrderNumber: it?.clientOrderNumber || undefined,
            clientOrderItemNumber: it?.clientOrderItemNumber != null ? Number(it.clientOrderItemNumber) : undefined,
            itemDeliveryDate: it?.itemDeliveryDate ? new Date(it.itemDeliveryDate) : undefined,
            internalResin: !!it?.internalResin,
            externalResin: !!it?.externalResin,
            lineTotal: Math.max(0, baseLine),
          };
        })
        .filter(Boolean) as any[];

      if (normalizedItems.length === 0) {
        return NextResponse.json({ error: 'Nenhum item atingiu a quantidade mínima com o percentual informado' }, { status: 400 });
      }
      if (hasDuplicateOrderItems(normalizedItems)) {
        return NextResponse.json({ error: duplicateOrderItemMessage }, { status: 409 });
      }

      const subtotal = normalizedItems.reduce((acc: number, i: any) => {
        const invInfo = i.inventoryItemId ? invMap.get(i.inventoryItemId) : undefined;
        const priceBy = invInfo?.priceBy ?? null;
        const unitWeightKg = invInfo?.unitWeightKg ?? null;
        return acc + lineBase(i, priceBy, unitWeightKg);
      }, 0);
      const discountTotal = 0;
      const total = subtotal;

      const baseCustomerName = String((base as any)?.customerName || (base as any)?.client?.name || '').trim();
      if (!baseCustomerName) return NextResponse.json({ error: 'Pedido base sem cliente válido' }, { status: 400 });
      const baseCustomerDocRaw = String((base as any)?.customerDoc || (base as any)?.client?.doc || '').trim();
      const customerDocNorm = baseCustomerDocRaw ? normalizeDoc(baseCustomerDocRaw) : undefined;

      let entityId: number | undefined = (base as any)?.entityId ?? undefined;
      if (!entityId && createdById) {
        const u = await prisma.user.findUnique({ where: { id: createdById }, select: { lastEntityId: true } });
        if (u?.lastEntityId) entityId = u.lastEntityId;
      }
      if (!entityId && createdById) {
        const links = await prisma.userEntity.findMany({
          where: { userId: createdById },
          select: { entityId: true },
          take: 2,
        });
        if (links.length === 1 && links[0]?.entityId) {
          entityId = links[0].entityId;
          await prisma.user.update({ where: { id: createdById }, data: { lastEntityId: entityId } }).catch(() => {});
        }
      }

      const baseOrderCreateData = {
        entityId,
        customerName: baseCustomerName,
        customerDoc: customerDocNorm || undefined,
        orderTypeId: Math.trunc(bonusOrderTypeId),
        clientId: Math.trunc(clientId),
        paymentTerms: null,
        createdById: createdById,
        subtotal,
        discountTotal,
        total,
        items: { create: normalizedItems },
      } as const;

      for (let attempt = 0; attempt < 5; attempt++) {
        const code = await generateNextSalesOrderCode(prisma);
        const orderCreateData = { ...baseOrderCreateData, code } as const;

        try {
          const created = await prisma.salesOrder.create({
            data: orderCreateData,
            include: { items: true },
          });
          return NextResponse.json(created, { status: 201 });
        } catch (e: any) {
          if (isUniqueSalesOrderCodeError(e)) continue;

          const msg = String(e?.message || e);
          if (!msg.includes('Could not figure out an ID in create')) throw e;

          try {
            const createdId = await prisma.$transaction(async (tx) => {
              const nextOrderIdRows = await tx.$queryRawUnsafe<any[]>('SELECT COALESCE(MAX(id), 0) + 1 as id FROM salesorder');
              const nextOrderId = nextOrderIdRows?.[0]?.id ? Number(nextOrderIdRows[0].id) : null;
              if (!nextOrderId || !Number.isFinite(nextOrderId) || nextOrderId <= 0) return null;

              await tx.$executeRawUnsafe(
                `INSERT INTO salesorder
                  (id, code, entityId, customerName, customerDoc, orderTypeId, clientId, paymentTerms, createdById, subtotal, discountTotal, total, createdAt, updatedAt)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
                Math.trunc(nextOrderId),
                code,
                entityId ?? null,
                baseCustomerName,
                customerDocNorm || null,
                Math.trunc(bonusOrderTypeId),
                Math.trunc(clientId),
                null,
                createdById ?? null,
                subtotal,
                discountTotal,
                total,
              );

              const id = Math.trunc(nextOrderId);

              const nextItemIdRows = await tx.$queryRawUnsafe<any[]>('SELECT COALESCE(MAX(id), 0) + 1 as id FROM salesorderitem');
              let nextItemId = nextItemIdRows?.[0]?.id ? Number(nextItemIdRows[0].id) : null;
              if (!nextItemId || !Number.isFinite(nextItemId) || nextItemId <= 0) return null;

              for (const it of normalizedItems as any[]) {
                const creasesJson = it.creases !== undefined ? JSON.stringify(it.creases) : null;
                await tx.$executeRawUnsafe(
                  `INSERT INTO salesorderitem
                    (id, orderId, inventoryItemId, sku, name, quantity, unit, unitPrice, discountPct, discountValue, lineTotal, width, length, grammage, diameter, tube, weightKg, creases, clientOrderNumber, clientOrderItemNumber, itemDeliveryDate, internalResin, externalResin)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                  Math.trunc(nextItemId),
                  Math.trunc(id),
                  it.inventoryItemId ?? null,
                  it.sku ?? null,
                  it.name,
                  Math.trunc(Number(it.quantity ?? 1)),
                  it.unit ?? null,
                  Number(it.unitPrice ?? 0),
                  Number(it.discountPct ?? 0),
                  Number(it.discountValue ?? 0),
                  Number(it.lineTotal ?? 0),
                  it.width ?? null,
                  it.length ?? null,
                  it.grammage ?? null,
                  it.diameter ?? null,
                  it.tube ?? null,
                  it.weightKg ?? null,
                  creasesJson,
                  it.clientOrderNumber ?? null,
                  it.clientOrderItemNumber ?? null,
                  it.itemDeliveryDate instanceof Date ? it.itemDeliveryDate : it.itemDeliveryDate ? new Date(it.itemDeliveryDate) : null,
                  it.internalResin ? 1 : 0,
                  it.externalResin ? 1 : 0,
                );
                nextItemId += 1;
              }

              return Math.trunc(id);
            });

            if (!createdId || !Number.isFinite(createdId)) {
              return NextResponse.json({ error: 'Falha ao obter ID do pedido após criação (fallback)' }, { status: 500 });
            }

            return NextResponse.json({ id: createdId }, { status: 201 });
          } catch (fallbackErr: any) {
            if (isUniqueSalesOrderCodeError(fallbackErr)) continue;
            throw fallbackErr;
          }
        }
      }

      return NextResponse.json({ error: 'Falha ao gerar número do pedido' }, { status: 500 });
    }

    const {
      customerName,
      customerDoc,
      customerId,
      orderTypeId: orderTypeIdRaw,
      triangularCustomerName,
      triangularCustomerDoc,
      paymentTerms,
      carrier,
      deliveryDate,
      notes: notesRaw,
      items,
      entityCnpj,
      entityDoc,
    } = body || {};
    if (!customerName) {
      return NextResponse.json({ error: 'customerName é obrigatório' }, { status: 400 });
    }

    const customerDocNorm = typeof customerDoc === 'string' ? normalizeDoc(customerDoc) : undefined;
    const triangularCustomerDocNorm = typeof triangularCustomerDoc === 'string' ? normalizeDoc(triangularCustomerDoc) : undefined;
    const notes =
      notesRaw == null ? null : String(notesRaw).trim().slice(0, 255) || null;

    let clientId: number | undefined = undefined;
    if (typeof customerId === 'number' && Number.isFinite(customerId) && customerId > 0) {
      clientId = Math.trunc(customerId);
    } else if (customerDocNorm) {
      const c = await prisma.client.findFirst({ where: { doc: customerDocNorm }, select: { id: true } }).catch(() => null);
      if (c?.id) clientId = Number(c.id);
    }

    const orderTypeId =
      typeof orderTypeIdRaw === 'number' && Number.isFinite(orderTypeIdRaw) && orderTypeIdRaw > 0
        ? Math.trunc(orderTypeIdRaw)
        : null;
    let isFreePaymentTermsOrderType = false;
    if (orderTypeId && Number.isFinite(orderTypeId) && orderTypeId > 0) {
      const ot = await prisma.orderType.findUnique({
        where: { id: orderTypeId },
        select: { kind: true },
      });
      const k = String((ot as any)?.kind || '').trim().toUpperCase();
      isFreePaymentTermsOrderType = k === 'BONIFICACAO' || k === 'AMOSTRA';
    }

    const parseDate = (value: any): Date | undefined => {
      if (!value) return undefined;
      if (value instanceof Date && !isNaN(value.getTime())) return value;
      if (typeof value === 'string') {
        const v = value.trim();
        if (!v) return undefined;
        let y: number;
        let m: number;
        let d: number;
        const iso = /^(\d{4})-(\d{2})-(\d{2})/;
        const dmy = /^(\d{2})\/(\d{2})\/(\d{4})$/;
        const ymd = /^(\d{4})(\d{2})(\d{2})$/;
        let mRes = v.match(iso);
        if (mRes) {
          y = Number(mRes[1]);
          m = Number(mRes[2]) - 1;
          d = Number(mRes[3]);
          const dt = new Date(y, m, d);
          return isNaN(dt.getTime()) ? undefined : dt;
        }
        mRes = v.match(dmy);
        if (mRes) {
          d = Number(mRes[1]);
          m = Number(mRes[2]) - 1;
          y = Number(mRes[3]);
          const dt = new Date(y, m, d);
          return isNaN(dt.getTime()) ? undefined : dt;
        }
        mRes = v.match(ymd);
        if (mRes) {
          y = Number(mRes[1]);
          m = Number(mRes[2]) - 1;
          d = Number(mRes[3]);
          const dt = new Date(y, m, d);
          return isNaN(dt.getTime()) ? undefined : dt;
        }
        const dt = new Date(v);
        return isNaN(dt.getTime()) ? undefined : dt;
      }
      return undefined;
    };
    let entityId: number | undefined;
    const rawCnpj = typeof entityCnpj === 'string' && entityCnpj.trim()
      ? entityCnpj
      : typeof entityDoc === 'string' && entityDoc.trim()
      ? entityDoc
      : undefined;
    if (rawCnpj) {
      const eid = await resolveEntityIdFromDoc(rawCnpj);
      if (eid) entityId = eid;
    }
    if (!entityId && createdById) {
      const u = await prisma.user.findUnique({ where: { id: createdById }, select: { lastEntityId: true } });
      if (u?.lastEntityId) entityId = u.lastEntityId;
    }
    if (!entityId && createdById) {
      const links = await prisma.userEntity.findMany({
        where: { userId: createdById },
        select: { entityId: true },
        take: 2,
      });
      if (links.length === 1 && links[0]?.entityId) {
        entityId = links[0].entityId;
        await prisma.user.update({ where: { id: createdById }, data: { lastEntityId: entityId } }).catch(() => {});
      }
    }
    const rawItems = Array.isArray(items) ? items : [];
    const invIds = rawItems
      .map((it: any) => Number(it?.inventoryItemId))
      .filter((n: any) => Number.isFinite(n) && n > 0);
    const invMap = new Map<number, {
      sku: string | null;
      priceBy?: string | null;
      unitWeightKg?: number | null;
      commercialFamily?: { erpCode: string | null; priceBy: string | null } | null;
    }>();
    if (invIds.length > 0) {
      const unique = Array.from(new Set(invIds));
      const invItems = await prisma.inventoryItem.findMany({
        where: { id: { in: unique } },
        select: { id: true, sku: true, unitWeightKg: true, commercialFamily: { select: { priceBy: true, erpCode: true } } },
      });
      for (const it of invItems) {
        const id = Number(it.id);
        if (!Number.isFinite(id) || id <= 0) continue;
        invMap.set(id, {
          sku: it.sku,
          priceBy: it.commercialFamily?.priceBy != null ? String(it.commercialFamily.priceBy) : null,
          unitWeightKg: it.unitWeightKg != null ? Number(it.unitWeightKg) : null,
          commercialFamily: it.commercialFamily,
        });
      }
    }

    const normalizedItems = rawItems.map((it: any) => {
      const qty = Number(it.quantity || 1);
      const price = Number(it.unitPrice || 0);
      const disc = Number(it.discountPct || 0);
      const discValue = Number(it.discountValue || 0);
      const inventoryItemId = it.inventoryItemId ? Number(it.inventoryItemId) : undefined;
      const invInfo = inventoryItemId ? invMap.get(inventoryItemId) : undefined;
      const priceBy = invInfo?.priceBy ?? null;
      const unitWeightKg = invInfo?.unitWeightKg ?? null;
      const base = lineBase(
        {
          quantity: qty,
          unitPrice: price,
          width: it.width ? Number(it.width) : undefined,
          length: it.length ? Number(it.length) : undefined,
          grammage: it.grammage ? Number(it.grammage) : undefined,
        },
        priceBy,
        unitWeightKg
      );
      const pb = String(priceBy || '').trim().toUpperCase();
      const unitFactor = pb === 'WEIGHT' || pb === 'PESO' ? computeWeightKg({ quantity: qty, width: it.width, length: it.length, grammage: it.grammage }, unitWeightKg) : qty;
      const lineDiscount = base * (disc / 100) + unitFactor * discValue;
      const lineTotal = Math.max(0, base - lineDiscount);
      return {
        inventoryItemId,
        sku: String(it.sku ?? '').trim() || invInfo?.sku || undefined,
        name: String(it.name || it.productName || 'Produto'),
        quantity: qty,
        unit: it.unit || undefined,
        unitPrice: price,
        discountPct: disc,
        discountValue: discValue,
        width: it.width ? Number(it.width) : undefined,
        length: it.length ? Number(it.length) : undefined,
        grammage: it.grammage ? Number(it.grammage) : undefined,
        diameter: it.diameter ? Number(it.diameter) : undefined,
        tube: it.tube ? Number(it.tube) : undefined,
        clientOrderNumber: it.clientOrderNumber || undefined,
        clientOrderItemNumber: it.clientOrderItemNumber ? Number(it.clientOrderItemNumber) : undefined,
        itemDeliveryDate: parseDate(it.itemDeliveryDate),
        internalResin: !!it.internalResin,
        externalResin: !!it.externalResin,
        creases: it.creases || undefined,
        lineTotal,
      };
    });
    if (hasDuplicateOrderItems(normalizedItems)) {
      return NextResponse.json({ error: duplicateOrderItemMessage }, { status: 409 });
    }
    const subtotal = normalizedItems.reduce((acc: number, i: any) => {
      const invInfo = i.inventoryItemId ? invMap.get(i.inventoryItemId) : undefined;
      const priceBy = invInfo?.priceBy ?? null;
      const unitWeightKg = invInfo?.unitWeightKg ?? null;
      return acc + lineBase(i, priceBy, unitWeightKg);
    }, 0);
    const discountTotal = normalizedItems.reduce((acc: number, i: any) => {
      const invInfo = i.inventoryItemId ? invMap.get(i.inventoryItemId) : undefined;
      const priceBy = invInfo?.priceBy ?? null;
      const unitWeightKg = invInfo?.unitWeightKg ?? null;
      const base = lineBase(i, priceBy, unitWeightKg);
      const pb = String(priceBy || '').trim().toUpperCase();
      const unitFactor = pb === 'WEIGHT' || pb === 'PESO' ? computeWeightKg(i, unitWeightKg) : Number(i.quantity ?? 0);
      return acc + (base * (Number(i.discountPct || 0) / 100) + unitFactor * Number(i.discountValue || 0));
    }, 0);
    const total = subtotal - discountTotal;

    if (clientId) {
      await prisma
        .$executeRawUnsafe('DELETE FROM clientpaymentterm WHERE clientId = ? AND id IS NULL', Math.trunc(clientId))
        .catch(() => {});
      const client = await prisma.client.findUnique({
        where: { id: clientId },
        select: { id: true, paymentTermId: true }
      });

      const linkedCount = await prisma.clientPaymentTerm.count({ where: { clientId } });
      const hasLinkedTerms = linkedCount > 0;

      if (!isFreePaymentTermsOrderType && hasLinkedTerms && (!paymentTerms || !String(paymentTerms).trim())) {
        return NextResponse.json({ error: 'Condição de pagamento é obrigatória para este cliente' }, { status: 400 });
      }

      if (!isFreePaymentTermsOrderType && paymentTerms && String(paymentTerms).trim()) {
        const raw = String(paymentTerms).trim();
        const m = raw.match(/^\[(\d+)\]/);

        const resolved = m?.[1]
          ? await prisma.paymentTerm.findFirst({ where: { code: Number(m[1]) } })
          : await prisma.paymentTerm.findFirst({
              where: { description: { equals: raw } }
            });

        if (hasLinkedTerms) {
          if (!resolved) {
            return NextResponse.json({ error: 'Condição de pagamento inválida para este cliente' }, { status: 400 });
          }
          const allowedRows = await prisma
            .$queryRawUnsafe<any[]>(
              'SELECT id FROM clientpaymentterm WHERE clientId = ? AND paymentTermId = ? AND id IS NOT NULL LIMIT 1',
              Math.trunc(clientId),
              Math.trunc(resolved.id),
            )
            .catch(() => []);
          if (!allowedRows || allowedRows.length === 0) {
            return NextResponse.json({ error: 'Condição de pagamento não permitida para este cliente' }, { status: 400 });
          }
        } else if (client?.paymentTermId && resolved?.id && client.paymentTermId !== resolved.id) {
          return NextResponse.json({ error: 'Condição de pagamento não corresponde ao cadastro do cliente' }, { status: 400 });
        }
      }

      const availableOrderTypesCount = await prisma.orderType.count({
        where: {
          priceTables: {
            some: {
              priceTable: {
                clients: { some: { clientId } },
                situacao: 1,
              },
            },
          },
          situacao: 1,
        },
      });
      const hasAvailableOrderTypes = availableOrderTypesCount > 0;
      if (hasAvailableOrderTypes && !orderTypeId) {
        return NextResponse.json({ error: 'Tipo de pedido é obrigatório para este cliente' }, { status: 400 });
      }
      if (hasAvailableOrderTypes && orderTypeId) {
        const allowed = await prisma.orderType.findFirst({
          where: {
            id: orderTypeId,
            situacao: 1,
            priceTables: {
              some: {
                priceTable: {
                  clients: { some: { clientId } },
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

    const baseOrderCreateData = {
      entityId,
      customerName,
      customerDoc: customerDocNorm || undefined,
      orderTypeId,
      clientId: clientId,
      triangularCustomerName: triangularCustomerName || undefined,
      triangularCustomerDoc: triangularCustomerDocNorm || undefined,
      paymentTerms: isFreePaymentTermsOrderType ? null : paymentTerms !== undefined && paymentTerms !== null ? String(paymentTerms) : undefined,
      carrier: carrier || undefined,
      deliveryDate: parseDate(deliveryDate),
      notes: notes || undefined,
      createdById: createdById,
      subtotal,
      discountTotal,
      total,
      items: { create: normalizedItems },
    } as const;

    if (campaignUse != null) {
      if (!createdById) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      if (!clientId || !orderTypeId || isFreePaymentTermsOrderType ||
          !['DISCOUNT', 'ITEMS'].includes(campaignUse.mode)) {
        return NextResponse.json({ error: 'Escolha de campanha inválida para este pedido.' }, { status: 400 });
      }

      const [client, orderType, tableId] = await Promise.all([
        prisma.client.findUnique({ where: { id: clientId }, select: { doc: true } }),
        prisma.orderType.findUnique({ where: { id: orderTypeId }, select: { codtipoped: true } }),
        getPrimaryOrderPriceTable(clientId, orderTypeId),
      ]);
      if (!client?.doc || normalizeDoc(client.doc) !== customerDocNorm || !orderType || !tableId) {
        return NextResponse.json({ error: 'Cliente, tipo de pedido ou tabela inválidos para a campanha.' }, { status: 400 });
      }

      const priceRows = await prisma.priceTableItem.findMany({
        where: { priceTableId: tableId, inventoryItemId: { in: invIds }, inventoryItem: { active: true } },
        select: { inventoryItemId: true, unitPrice: true },
      });
      const prices = new Map(priceRows.map(row => [row.inventoryItemId, row.unitPrice]));
      const saleLines = normalizedItems.map(item => {
        const inv = item.inventoryItemId ? invMap.get(item.inventoryItemId) : undefined;
        const base = lineBase(item, inv?.priceBy, inv?.unitWeightKg);
        const priceBy = String(inv?.priceBy ?? '').trim().toUpperCase();
        const units = priceBy === 'WEIGHT' || priceBy === 'PESO' ? computeWeightKg(item, inv?.unitWeightKg) : item.quantity;
        const originalDiscount = base * item.discountPct / 100 + units * item.discountValue;
        return { ...item, base, originalDiscount };
      });
      if (!saleLines.length || !Number.isFinite(total) || saleLines.some(item =>
        !item.inventoryItemId || prices.get(item.inventoryItemId) !== item.unitPrice ||
        !Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > 2147483647 ||
        !Number.isFinite(item.base) || item.base < 0 ||
        item.discountPct < 0 || item.discountPct > 100 || item.discountValue < 0 ||
        item.originalDiscount - item.base > Number.EPSILON * Math.max(1, item.base)
      )) {
        return NextResponse.json({ error: 'Confira quantidades, preços e descontos dos itens da venda antes de usar a campanha.' }, { status: 400 });
      }

      const campaign = await getPromotionalCampaignsForOrder({
        clientId, customerDoc: client.doc, orderTypeId, orderType, paymentTerms,
        createdBy: { doc: (session?.user as { doc?: string } | undefined)?.doc },
        items: normalizedItems.map(item => {
          const id = item.inventoryItemId;
          const inventoryItem = id ? invMap.get(id) : undefined;
          return { ...item, sku: inventoryItem?.sku, inventoryItem: { ...inventoryItem, id } };
        }),
      });
      const availableCents = moneyCents(campaign?.bonusValue ?? 0);
      const campaignCodes = campaign?.campaigns.map(entry => entry.campaignCode);
      const selectionMatches = Array.isArray(campaignUse.campaignCodes)
        ? JSON.stringify(campaignUse.campaignCodes) === JSON.stringify(campaignCodes) &&
          campaignUse.availableCents === availableCents
        : campaignCodes?.length === 1 && campaign?.campaignCode === campaignUse.campaignCode;
      if (!campaign || !selectionMatches ||
          !Number.isSafeInteger(availableCents) || availableCents <= 0 || availableCents > 2147483647) {
        return NextResponse.json({ error: 'A campanha do pedido mudou. Confira o bônus disponível antes de salvar.' }, { status: 409 });
      }

      const bonus = campaignUse.mode === 'ITEMS'
        ? await getCampaignBonusOrderItems(tableId, campaignUse.items)
        : null;
      if (bonus && 'error' in bonus) return NextResponse.json({ error: bonus.error }, { status: 400 });
      const bonusItemsCents = bonus ? moneyCents(bonus.subtotal) : 0;
      const orderDiscountCents = campaignDiscountCents(campaign.bonusValue, total, bonusItemsCents);
      const usedCents = bonus ? bonusItemsCents : orderDiscountCents;
      if (!usedCents || usedCents > availableCents) {
        return NextResponse.json({ error: 'O valor escolhido deve ser maior que zero e caber no bônus disponível.' }, { status: 400 });
      }

      const discount = orderDiscountCents / 100;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          const created = await prisma.$transaction(async tx => {
            const sale = await tx.salesOrder.create({
              data: {
                ...baseOrderCreateData,
                code: await generateNextSalesOrderCode(tx),
                discountTotal: discountTotal + discount,
                total: Math.max(0, total - discount),
              },
              select: { id: true },
            });
            const bonusOrder = bonus && await tx.salesOrder.create({
              data: {
                entityId, clientId, customerName, customerDoc: customerDocNorm, createdById,
                code: await generateNextSalesOrderCode(tx),
                orderTypeId: bonus.orderTypeId,
                deliveryDate: baseOrderCreateData.deliveryDate,
                subtotal: bonus.subtotal,
                total: bonus.subtotal,
                items: { create: bonus.items.map(item => ({ ...item })) },
              },
              select: { id: true, code: true },
            });
            await tx.salesOrderCampaignUse.create({
              data: {
                orderId: sale.id, requestId: campaignRequestId, salePriceTableId: tableId,
                bonusOrderId: bonusOrder?.id, bonusPriceTableId: bonus?.priceTableId,
                availableCents, usedCents, orderDiscountCents,
                campaignCode: campaign.campaignCode, campaignDescription: campaign.campaignDescription,
              },
            });
            return { id: sale.id, bonusOrder };
          });
          return NextResponse.json(created, { status: 201 });
        } catch (error) {
          const saved = await existingCampaignOrder();
          if (saved) return NextResponse.json(saved, { status: 201 });
          if (!isUniqueSalesOrderCodeError(error)) throw error;
        }
      }
      return NextResponse.json({ error: 'Falha ao gerar número do pedido' }, { status: 500 });
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const code = await generateNextSalesOrderCode(prisma);
      const orderCreateData = { ...baseOrderCreateData, code } as const;

      try {
        const created = await prisma.salesOrder.create({
          data: orderCreateData,
          include: { items: true },
        });
        return NextResponse.json(created, { status: 201 });
      } catch (e: any) {
        if (isUniqueSalesOrderCodeError(e)) continue;

        const msg = String(e?.message || e);
        if (!msg.includes('Could not figure out an ID in create')) throw e;

        try {
          const createdId = await prisma.$transaction(async (tx) => {
            const nextOrderIdRows = await tx.$queryRawUnsafe<any[]>('SELECT COALESCE(MAX(id), 0) + 1 as id FROM salesorder');
            const nextOrderId = nextOrderIdRows?.[0]?.id ? Number(nextOrderIdRows[0].id) : null;
            if (!nextOrderId || !Number.isFinite(nextOrderId) || nextOrderId <= 0) return null;

            await tx.$executeRawUnsafe(
              `INSERT INTO salesorder
                (id, code, entityId, customerName, customerDoc, orderTypeId, clientId, triangularCustomerName, triangularCustomerDoc, paymentTerms, carrier, deliveryDate, notes, createdById, subtotal, discountTotal, total, createdAt, updatedAt)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
              Math.trunc(nextOrderId),
              code,
              entityId ?? null,
              customerName,
              customerDocNorm || null,
              orderTypeId ?? null,
              clientId ?? null,
              triangularCustomerName || null,
              triangularCustomerDocNorm || null,
              isFreePaymentTermsOrderType ? null : paymentTerms !== undefined && paymentTerms !== null ? String(paymentTerms) : null,
              carrier || null,
              parseDate(deliveryDate) ?? null,
              notes || null,
              createdById ?? null,
              subtotal,
              discountTotal,
              total,
            );

            const id = Math.trunc(nextOrderId);

            const nextItemIdRows = await tx.$queryRawUnsafe<any[]>('SELECT COALESCE(MAX(id), 0) + 1 as id FROM salesorderitem');
            let nextItemId = nextItemIdRows?.[0]?.id ? Number(nextItemIdRows[0].id) : null;
            if (!nextItemId || !Number.isFinite(nextItemId) || nextItemId <= 0) return null;

            for (const it of normalizedItems as any[]) {
              const creasesJson = it.creases !== undefined ? JSON.stringify(it.creases) : null;
              await tx.$executeRawUnsafe(
                `INSERT INTO salesorderitem
                  (id, orderId, inventoryItemId, sku, name, quantity, unit, unitPrice, discountPct, discountValue, lineTotal, width, length, grammage, diameter, tube, weightKg, creases, clientOrderNumber, clientOrderItemNumber, itemDeliveryDate, internalResin, externalResin)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                Math.trunc(nextItemId),
                Math.trunc(id),
                it.inventoryItemId ?? null,
                it.sku ?? null,
                it.name,
                Math.trunc(Number(it.quantity ?? 1)),
                it.unit ?? null,
                Number(it.unitPrice ?? 0),
                Number(it.discountPct ?? 0),
                Number(it.discountValue ?? 0),
                Number(it.lineTotal ?? 0),
                it.width ?? null,
                it.length ?? null,
                it.grammage ?? null,
                it.diameter ?? null,
                it.tube ?? null,
                it.weightKg ?? null,
                creasesJson,
                it.clientOrderNumber ?? null,
                it.clientOrderItemNumber ?? null,
                it.itemDeliveryDate instanceof Date ? it.itemDeliveryDate : (it.itemDeliveryDate ? new Date(it.itemDeliveryDate) : null),
                it.internalResin ? 1 : 0,
                it.externalResin ? 1 : 0,
              );
              nextItemId += 1;
            }

            return Math.trunc(id);
          });

          if (!createdId || !Number.isFinite(createdId)) {
            return NextResponse.json({ error: 'Falha ao obter ID do pedido após criação (fallback)' }, { status: 500 });
          }

          return NextResponse.json({ id: createdId }, { status: 201 });
        } catch (fallbackErr: any) {
          if (isUniqueSalesOrderCodeError(fallbackErr)) continue;
          throw fallbackErr;
        }
      }
    }

    return NextResponse.json({ error: 'Falha ao gerar número do pedido' }, { status: 500 });
  } catch (err: any) {
    console.error('Create order error:', err);
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
