import { NextResponse } from 'next/server';
import { prisma } from '../../../../../../lib/prisma';
import { campaignItemValue, moneyCents, readStoredBonusItems } from '../../../../../../lib/campaign-bonus';
import { getCampaignBonusOrderItems } from '../../../../../../lib/sales-order-campaign-use';
import { getOrderItemEditorId, lockOrderForItemEdit, OrderItemEditError, recalculateOrderAfterItemEdit } from '../../../../../../lib/sales-order-item-edit';

export async function PATCH(request: Request, props: { params: Promise<{ id: string }> }) {
  try {
    const userId = await getOrderItemEditorId();
    const orderId = Number((await props.params).id);
    const { operation, inventoryItemId, quantity } = (await request.json().catch(() => null)) ?? {};
    if (!Number.isSafeInteger(orderId) || orderId <= 0 ||
        !Number.isSafeInteger(inventoryItemId) || inventoryItemId <= 0 || inventoryItemId > 2147483647 ||
        !['add', 'set', 'remove'].includes(operation) ||
        (operation !== 'remove' && (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647))) {
      return NextResponse.json({ error: 'Confira o item e a quantidade da bonificação.' }, { status: 400 });
    }

    await prisma.$transaction(async tx => {
      const edit = await lockOrderForItemEdit(tx, orderId, userId);
      const use = edit.sale.campaignUse;
      const items = readStoredBonusItems(use?.bonusItems);
      if (edit.isBonusOrder || !items || !use?.bonusPriceTableId || use.bonusOrderId) {
        throw new OrderItemEditError('A venda não possui uma seleção de bonificação no próprio pedido.', 404);
      }

      const index = items.findIndex(item => item.inventoryItemId === inventoryItemId);
      if (operation === 'add') {
        if (index >= 0) throw new OrderItemEditError('Este item já está na bonificação. Ajuste a quantidade na lista.');
        const result = await getCampaignBonusOrderItems(use.bonusPriceTableId, [{ inventoryItemId, quantity }], tx);
        if ('error' in result) throw new OrderItemEditError(result.error ?? 'Item indisponível para bonificação.', 400);
        items.push(...result.items);
      } else {
        if (index < 0) throw new OrderItemEditError('Item bonificado não encontrado.', 404);
        if (operation === 'remove') {
          items.splice(index, 1);
        } else {
          const item = items[index];
          const lineTotal = campaignItemValue({
            ...item, quantity,
            inventoryItem: { unitWeightKg: item.unitWeightKg, commercialFamily: { priceBy: item.priceBy } },
          });
          if (!Number.isFinite(lineTotal) || moneyCents(lineTotal) <= 0) {
            throw new OrderItemEditError('O item está sem valor válido para bonificação.', 400);
          }
          items[index] = { ...item, quantity, lineTotal };
        }
      }
      await recalculateOrderAfterItemEdit(tx, edit, items);
    }, { isolationLevel: 'ReadCommitted' });

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof OrderItemEditError) return NextResponse.json({ error: error.message }, { status: error.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Falha ao atualizar a bonificação.' }, { status: 500 });
  }
}
