import { NextResponse } from 'next/server';
import { prisma } from '../../../../../../lib/prisma';
import { getServerSession } from 'next-auth';
import { authOptions } from '../../../../../../lib/auth';
import { isLegacyCampaignDiscount, moneyCents } from '../../../../../../lib/campaign-bonus';
import {
  campaignBonusIntegrationMessage, campaignErpSelect, formatErpDiscountOrd, formatErpOrderDiscountPct,
  getCampaignErpDiscountCents, getSavedBonusErpItems, hasIntegratedErpOrder,
} from '../../../../../../lib/sales-order-campaign-use';

async function ensureSalesOrderItemSdoPedColumn(): Promise<void> {
  const g = global as any;
  if (g.__salesOrderItemSdoPedEnsured) return;
  try {
    await prisma.$executeRawUnsafe('ALTER TABLE `salesorderitem` ADD COLUMN `sdoPed` FLOAT NOT NULL DEFAULT 0');
  } catch {}
  g.__salesOrderItemSdoPedEnsured = true;
}

function formatDiscountPct(v: any, campaign = false): string {
  const n = Number(v ?? 0);
  return Number.isFinite(n) && n > 0 ? n.toFixed(campaign ? 8 : 2) : '0';
}

function formatDiscountValue(v: any): string {
  const n = Number(v ?? 0);
  return Number.isFinite(n) && n > 0 ? n.toFixed(2) : '0';
}

function translateErrorSubType(v: any): string {
  const s = String(v || '').trim().toUpperCase();
  if (s === 'ERROR') return 'ERRO';
  if (s === 'INFORMATION' || s === 'INFO') return 'INFORMAÇÃO';
  if (s === 'WARNING' || s === 'WARN') return 'AVISO';
  return s || 'ERRO';
}

function extractMessages(data: any): string[] {
  const msgs: string[] = [];
  const pushFrom = (obj: any) => {
    if (!obj || typeof obj !== 'object') return;
    if (obj.ErrorSubType || obj.ErrorDescription) {
      const label = translateErrorSubType(obj.ErrorSubType);
      const desc = String(obj.ErrorDescription || '').trim();
      msgs.push(`${label}: ${desc || '-'}`);
    }
  };

  if (Array.isArray(data)) {
    for (const it of data) pushFrom(it);
    return msgs;
  }

  pushFrom(data);
  if (Array.isArray(data?.RowErrors)) {
    for (const it of data.RowErrors) pushFrom(it);
  }
  return msgs;
}

export async function POST(request: Request, props: { params: Promise<{ id: string }> }) {
    const params = await props.params;
    const sendingStatus = 'Aguardando Integração';
    let claim: { id: number; previousStatus: string } | undefined;
    let acceptedByErp = false;
    try {
      await ensureSalesOrderItemSdoPedColumn();
      const session = await getServerSession(authOptions);
      const userId = session?.user ? Number((session.user as any).id) : null;
      if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

      let resource = 'inserePedido';
      try {
        const body = await request.json();
        if (body && typeof body === 'object' && (body as any).resource) {
          resource = String((body as any).resource || '').trim() || 'inserePedido';
        }
      } catch {
        // Body might be empty, ignore
      }

      // Fetch user settings for integration mode
      const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { erpIntegrationMode: true }
      });
      const integrationRoute = user?.erpIntegrationMode === 'PROD' ? 'prd' : 'tst';

      const id = Number(params.id);
      
      // Fetch order with related data
      const order = await prisma.salesOrder.findUnique({
        where: { id },
        include: {
          entity: true,
          client: true,
          campaignUse: { select: campaignErpSelect },
          campaignOrigin: { select: {
            bonusPriceTableId: true, order: { select: { status: true, erpOrderNumber: true } },
          } },
          items: {
            include: {
              inventoryItem: true
            }
          }
        }
      });

      if (!order) {
        return NextResponse.json({ error: 'Pedido não encontrado' }, { status: 404 });
      }
      if (resource !== 'checkPedidoExiste' && order.campaignOrigin &&
          (!hasIntegratedErpOrder(order.campaignOrigin.order) || hasIntegratedErpOrder(order))) {
        return NextResponse.json({ error: campaignBonusIntegrationMessage }, { status: 409 });
      }
      if (resource !== 'checkPedidoExiste' && order.campaignUse &&
          order.campaignUse.usedCents > order.campaignUse.availableCents &&
          (Array.isArray(order.campaignUse.bonusItems) ||
            (order.campaignUse.bonusOrder && !hasIntegratedErpOrder(order.campaignUse.bonusOrder)))) {
        return NextResponse.json({ error: 'Os itens bonificados excedem o bônus disponível. Ajuste a bonificação antes de enviar.' }, { status: 409 });
      }
      const hasCampaign = Boolean(order.campaignUse || order.campaignOrigin);
      if (hasCampaign && resource !== 'checkPedidoExiste' && !order.items.length) {
        return NextResponse.json({ error: 'Inclua pelo menos um item antes de enviar o pedido ao ERP.' }, { status: 400 });
      }

      const customerDocRaw = order.client?.doc || order.customerDoc || '';

      let entityDoc = (order.entity?.cnpj || '').replace(/\D/g, '');
      let effectiveEntityId: number | null = (order as any)?.entityId != null ? Number((order as any).entityId) : null;
      const sessionEntityIdRaw = (session as any)?.entityId ?? (session as any)?.activeEntityId ?? null;
      const sessionEntityId = sessionEntityIdRaw ? Number(sessionEntityIdRaw) : null;
      if ((!entityDoc || !effectiveEntityId) && sessionEntityId && Number.isFinite(sessionEntityId) && sessionEntityId > 0) {
          const entity = await prisma.entity.findUnique({ where: { id: Math.trunc(sessionEntityId) } });
          if (entity) {
            entityDoc = (entity.cnpj || '').replace(/\D/g, '');
            effectiveEntityId = entity.id;
          }
      }
      if ((!entityDoc || !effectiveEntityId) && userId) {
          const userLast = await prisma.user.findUnique({
              where: { id: userId },
              select: { lastEntityId: true }
          });
          if (userLast?.lastEntityId) {
               const entity = await prisma.entity.findUnique({ where: { id: userLast.lastEntityId } });
               if (entity) {
                 entityDoc = (entity.cnpj || '').replace(/\D/g, '');
                 effectiveEntityId = entity.id;
               }
          } else {
               const links = await prisma.userEntity.findMany({ where: { userId }, select: { entityId: true }, take: 2 });
               if (links.length === 1 && links[0]?.entityId) {
                 const entity = await prisma.entity.findUnique({ where: { id: links[0].entityId } });
                 if (entity) {
                   entityDoc = (entity.cnpj || '').replace(/\D/g, '');
                   effectiveEntityId = entity.id;
                   await prisma.user.update({ where: { id: userId }, data: { lastEntityId: entity.id } }).catch(() => {});
                 }
               }
          }
      }
      if (!hasCampaign && effectiveEntityId && (!order.entityId || !Number.isFinite(Number(order.entityId)))) {
        await prisma.salesOrder.update({ where: { id: order.id }, data: { entityId: Math.trunc(effectiveEntityId) } }).catch(() => {});
      }

      if (!customerDocRaw) return NextResponse.json({ error: 'CNPJ do cliente não encontrado.' }, { status: 400 });
      if (!entityDoc) return NextResponse.json({ error: 'Representante (Entidade) não identificado no pedido.' }, { status: 400 });

      const invIds = Array.from(
        new Set(
          (order.items || [])
            .map((it: any) => Number(it?.inventoryItemId ?? it?.inventoryItem?.id))
            .filter((n: any) => Number.isFinite(n) && n > 0)
        )
      );
      const clientId = (order as any)?.clientId != null ? Number((order as any).clientId) : (order as any)?.client?.id != null ? Number((order as any).client?.id) : null;
      const orderTypeId = (order as any)?.orderTypeId != null ? Number((order as any).orderTypeId) : null;
      let salesChannel = 1;
      let isFreePaymentTermsOrderType = false;
      if (orderTypeId && Number.isFinite(orderTypeId) && orderTypeId > 0) {
        const ot = await prisma.orderType.findUnique({
          where: { id: Math.trunc(orderTypeId) },
          select: { codtipoped: true, kind: true },
        });
        const ch = Number((ot as any)?.codtipoped);
        if (Number.isFinite(ch) && ch > 0) salesChannel = Math.trunc(ch);
        const k = String((ot as any)?.kind || '').trim().toUpperCase();
        isFreePaymentTermsOrderType = k === 'BONIFICACAO' || k === 'AMOSTRA';
      }

      // Extract Payment Terms Code (assuming format "[code] description")
      let paymentTermsErp = 30; // Default
      if (isFreePaymentTermsOrderType) {
        paymentTermsErp = 0;
      } else {
        if (resource !== 'checkPedidoExiste') {
        if (!order.paymentTerms) {
          return NextResponse.json({ error: 'Condição de Pagamento não informada. Por favor, selecione uma condição de pagamento.' }, { status: 400 });
        }
        const match = String(order.paymentTerms || '').match(/^\[(\d+)\]/);
        if (match && match[1]) {
          paymentTermsErp = parseInt(match[1], 10);
        } else {
          const term = await prisma.paymentTerm.findFirst({
            where: { description: { equals: String(order.paymentTerms || '').trim() } }
          });
          if (term?.code) paymentTermsErp = term.code;
        }
        }
      }
      const priceTableByInvId = new Map<number, { id: number; nrtabpre: string; descricao: string }>();
      if (clientId && Number.isFinite(clientId) && clientId > 0 && orderTypeId && Number.isFinite(orderTypeId) && orderTypeId > 0 && invIds.length > 0) {
        const [clientLinks, typeLinks] = await Promise.all([
          prisma.clientPriceTable.findMany({ where: { clientId: Math.trunc(clientId) }, select: { priceTableId: true } }),
          prisma.orderTypePriceTable.findMany({ where: { orderTypeId: Math.trunc(orderTypeId) }, select: { priceTableId: true } }),
        ]);
        const clientPtIds = new Set(clientLinks.map((l) => Number(l.priceTableId)));
        const campaignPriceTableId = order.campaignOrigin?.bonusPriceTableId ?? order.campaignUse?.salePriceTableId;
        const allowedPtIds = campaignPriceTableId ? [campaignPriceTableId] : Array.from(
          new Set(typeLinks.map((l) => Number(l.priceTableId)).filter((id) => clientPtIds.has(id)))
        ).filter((n) => Number.isFinite(n) && n > 0);
        if (allowedPtIds.length > 0) {
          const rows = await prisma.priceTableItem.findMany({
            where: { priceTableId: { in: allowedPtIds }, inventoryItemId: { in: invIds } },
            select: {
              inventoryItemId: true,
              priceTableId: true,
              unitPrice: true,
              priceTable: { select: { id: true, nrtabpre: true, descricao: true } },
            },
          });
          const bestByInvId = new Map<number, { unitPrice: number; priceTable: { id: number; nrtabpre: string; descricao: string } }>();
          for (const r of rows) {
            const invId = Number((r as any)?.inventoryItemId);
            if (!Number.isFinite(invId) || invId <= 0) continue;
            const unitPrice = Number((r as any)?.unitPrice ?? 0);
            const existing = bestByInvId.get(invId);
            const pt = (r as any)?.priceTable;
            const ptId = Number((r as any)?.priceTableId);
            const exPtId = Number((existing as any)?.priceTable?.id);
            const shouldReplace =
              !existing ||
              unitPrice < existing.unitPrice ||
              (unitPrice === existing.unitPrice &&
                Number.isFinite(ptId) &&
                ptId > 0 &&
                (!Number.isFinite(exPtId) || exPtId <= 0 || ptId < exPtId));
            if (shouldReplace && pt && typeof pt === 'object') bestByInvId.set(invId, { unitPrice, priceTable: pt });
          }
          for (const [k, v] of bestByInvId.entries()) {
            if (v?.priceTable?.id) priceTableByInvId.set(k, v.priceTable);
          }
        }
      }

      // Construct Payload
      const payload: any = {
        route: integrationRoute,
        module: "mpd",
        version: "v1",
        resource: resource,
        method: "POST",
        params: {},
      };
      const bonusItems = resource === 'checkPedidoExiste' ? [] : await getSavedBonusErpItems(order.id, order.campaignUse);
      const storedDiscountCents = order.campaignUse?.orderDiscountCents ?? 0;
      const orderDiscountCents = getCampaignErpDiscountCents(order.total, order.campaignUse);
      const remainingDiscount = (orderDiscountCents - storedDiscountCents) / 100;
      const legacyCampaignDiscount = Boolean(order.campaignUse && isLegacyCampaignDiscount(order.campaignUse));

      if (resource === 'checkPedidoExiste') {
        const erpOrderNumber = String((order as any)?.erpOrderNumber || '').trim();
        if (!erpOrderNumber) {
          return NextResponse.json({ error: 'Pedido ERP não informado no pedido.' }, { status: 400 });
        }
        payload.params = {
          order: {
            branchId: "01",
            entityDoc: entityDoc,
            customerDoc: customerDocRaw.replace(/\D/g, ''),
            erpOrderNumber,
            code: erpOrderNumber,
          },
        };
      } else {
        payload.params = {
          order: {
            salesChannel: salesChannel,
            paymentTermsErp: paymentTermsErp,
            branchId: "01",
            id: order.id,
            code: order.code,
            customerDoc: customerDocRaw.replace(/\D/g, ''),
            triangularCustomerDoc: order.triangularCustomerDoc ? order.triangularCustomerDoc.replace(/\D/g, '') : "",
            discountOrd: formatErpOrderDiscountPct(orderDiscountCents, moneyCents(order.total) + storedDiscountCents),
            valueDiscountOrd: "0",
            deliveryDate: order.deliveryDate ? order.deliveryDate.toISOString().split('T')[0] : new Date().toISOString().split('T')[0],
            observ: order.notes || "Integração via Portal",
            entityDoc: entityDoc
          },
          orderitem: order.items.map(item => {
            const invId = Number((item as any)?.inventoryItemId ?? (item as any)?.inventoryItem?.id);
            const pt = Number.isFinite(invId) && invId > 0 ? priceTableByInvId.get(invId) : null;
            return {
              priceTableId: pt?.id ?? 0,
              priceTableCode: pt?.nrtabpre ?? "",
              orderId: order.id,
              sku: item.sku || item.inventoryItem?.sku || "",
              quantity: item.quantity,
              discountPct: formatDiscountPct(item.discountPct, legacyCampaignDiscount),
              discountOrd: formatErpDiscountOrd(item.discountPct),
              discountValue: formatDiscountValue((item as any)?.discountValue),
              clientOrderNumber: item.clientOrderNumber || "",
              clientOrderItemNumber: item.clientOrderItemNumber || 0,
              deliveryDate: item.itemDeliveryDate ? item.itemDeliveryDate.toISOString().split('T')[0] : "",
              externalResin: item.externalResin ? "S" : "N",
              internalResin: item.internalResin ? "S" : "N"
            };
          }),
          orderitemcamp: bonusItems,
        };
      }

      console.log('Integrate Order Payload:', JSON.stringify(payload, null, 2));

      // Get ERP URL from settings
      const erpSetting = await prisma.systemSetting.findUnique({
        where: { key: 'erpUrl' }
      });
      const erpUrl = erpSetting?.value || 'http://cvserver13:8484';
      const apiUrl = erpUrl.endsWith('/') ? `${erpUrl}apiIntegrTotvsDts/` : `${erpUrl}/apiIntegrTotvsDts/`;

      if (hasCampaign && resource !== 'checkPedidoExiste') {
        if (order.status === sendingStatus || hasIntegratedErpOrder(order)) {
          return NextResponse.json({ error: 'O pedido já está em integração ou foi enviado ao ERP.' }, { status: 409 });
        }
        const reserved = await prisma.$transaction(async tx => {
          const result = await tx.salesOrder.updateMany({
            where: { id: order.id, status: order.status, updatedAt: order.updatedAt },
            data: {
              status: sendingStatus,
              ...(!order.entityId && effectiveEntityId ? { entityId: Math.trunc(effectiveEntityId) } : {}),
              ...(remainingDiscount > 0 && {
                discountTotal: { increment: remainingDiscount }, total: { decrement: remainingDiscount },
                totalWithTax: 0, lastTaxSimulation: null,
              }),
            },
          });
          if (result.count && remainingDiscount > 0) {
            await tx.salesOrderCampaignUse.update({ where: { orderId: order.id }, data: { orderDiscountCents } });
          }
          return result;
        });
        if (!reserved.count) {
          return NextResponse.json({ error: 'O pedido foi atualizado. Confira os itens e envie novamente.' }, { status: 409 });
        }
        claim = { id: order.id, previousStatus: order.status };
      }

      // Call External API
      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json; charset=UTF-8'
        },
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
          const text = await response.text();
          let parsed: any = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = null;
          }
          const messages = extractMessages(parsed);
          console.error('External API Error:', text);
          return NextResponse.json(
            {
              error: `Erro na API externa: ${response.status} - ${text}`,
              messages,
              payloadSent: payload
            },
            { status: response.status }
          );
      }

      const data = await response.json();
      console.log('Integration Result:', JSON.stringify(data, null, 2));

      // Analyze Response
      const messages: string[] = [];
      let hasError = false;
      let hasInfo = false;
      let erpOrderNumber: string | null = null;

      const translateErrorSubType = (v: any): string => {
        const s = String(v || '').trim().toUpperCase();
        if (s === 'ERROR') return 'ERRO';
        if (s === 'INFORMATION' || s === 'INFO') return 'INFORMAÇÃO';
        if (s === 'WARNING' || s === 'WARN') return 'AVISO';
        return s || '-';
      };

      const processItem = (item: any) => {
          if (item && typeof item === 'object') {
               if (item.ErrorNumber) {
                   erpOrderNumber = String(item.ErrorNumber);
               }

               if (item.ErrorSubType) {
                   const subTypeRaw = String(item.ErrorSubType || '').trim().toUpperCase();
                   const label = translateErrorSubType(item.ErrorSubType);
                   const msg = `${label}: ${item.ErrorDescription || ''}`;
                   messages.push(msg);
                   if (subTypeRaw === 'ERROR') hasError = true;
                   if (subTypeRaw === 'INFORMATION') hasInfo = true;
               }
          }
      };

      if (Array.isArray(data)) {
          data.forEach(processItem);
      } else if (data && typeof data === 'object') {
          processItem(data);
          if (Array.isArray(data.RowErrors)) {
              data.RowErrors.forEach(processItem);
          }
      }

      // Determine new status
      let newStatus = order.status;
      if (hasError) {
          newStatus = 'Erro na integração';
      } else if (hasInfo) {
          newStatus = 'Integrado';
      }
      acceptedByErp = hasInfo && !hasError;

      // Update Order
      // Logic modified: If status changes, create new history. If status is same, update latest history.
      if (resource !== 'checkPedidoExiste') {
        await prisma.$transaction(async tx => {
          if (newStatus !== order.status) {
              const updateData: any = {
                  status: newStatus,
                  statusHistory: {
                      create: {
                          status: newStatus,
                          messages: messages
                      }
                  }
              };

              if (newStatus === 'Integrado' && erpOrderNumber) {
                  updateData.erpOrderNumber = erpOrderNumber;
              }

              await tx.salesOrder.update({
                  where: { id: order.id },
                  data: updateData
              });
          } else {
              // Status unchanged
              const lastHistory = await tx.salesOrderStatusHistory.findFirst({
                  where: { orderId: order.id },
                  orderBy: { changedAt: 'desc' }
              });

              if (lastHistory) {
                  // Update existing history record
                  await tx.salesOrderStatusHistory.update({
                      where: { id: lastHistory.id },
                      data: {
                          changedAt: new Date(),
                          messages: messages
                      }
                  });
              } else {
                  // No history exists (edge case), create one
                  await tx.salesOrderStatusHistory.create({
                      data: {
                          orderId: order.id,
                          status: newStatus,
                          messages: messages
                      }
                  });
              }
          }
          if (hasInfo && !hasError && bonusItems.length && order.campaignUse?.bonusOrderId) {
            const bonusErpOrderNumber = String(data?.bonusErpOrderNumber ?? '').trim();
            await tx.salesOrder.update({
              where: { id: order.campaignUse.bonusOrderId },
              data: {
                status: 'Integrado',
                ...(bonusErpOrderNumber ? { erpOrderNumber: bonusErpOrderNumber } : {}),
                statusHistory: { create: { status: 'Integrado', messages: [`Bonificação enviada com a venda ${order.code}.`] } },
              },
            });
          }
        });
      }

      if (resource === 'checkPedidoExiste') {
        return NextResponse.json(data);
      }
      return NextResponse.json({ ...data, newStatus, messages });

    } catch (err: any) {
      console.error('Integration Error:', err);
      return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
    } finally {
      if (claim && !acceptedByErp) {
        await prisma.salesOrder.updateMany({
          where: { id: claim.id, status: sendingStatus },
          data: { status: claim.previousStatus },
        }).catch(error => console.error('Erro ao liberar pedido após a integração:', error));
      }
    }
}
