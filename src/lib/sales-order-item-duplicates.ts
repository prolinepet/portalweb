type OrderItemIdentity = {
  inventoryItemId?: number | null;
  inventoryItem?: { id: number; sku?: string | null } | null;
  sku?: string | null;
};

function itemKeys(item: OrderItemIdentity): string[] {
  const id = item.inventoryItemId ?? item.inventoryItem?.id;
  const sku = (item.sku?.trim() || item.inventoryItem?.sku?.trim())?.toUpperCase();
  const keys: string[] = [];
  if (id && Number.isInteger(id) && id > 0) keys.push(`id:${id}`);
  if (sku) keys.push(`sku:${sku}`);
  return keys;
}

export function hasOrderItem(items: readonly OrderItemIdentity[], candidate: OrderItemIdentity): boolean {
  const keys = itemKeys(candidate);
  return items.some((item) => itemKeys(item).some((key) => keys.includes(key)));
}

export function hasDuplicateOrderItems(items: readonly OrderItemIdentity[]): boolean {
  const seen = new Set<string>();
  return items.some((item) => {
    const keys = itemKeys(item);
    if (keys.some((key) => seen.has(key))) return true;
    keys.forEach((key) => seen.add(key));
    return false;
  });
}

export const duplicateOrderItemMessage = 'Este item já está no pedido. Ajuste a quantidade na linha existente.';
