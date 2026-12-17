"use client";

import { useEffect, useState } from 'react';

export type CatalogItem = {
  id: number;
  name: string;
  sku?: string | null;
  unit?: string | null;
  unitPrice?: number | null;
};

export function OrderItemPicker<Item extends CatalogItem>({
  clientId, orderTypeId, bonusOrderId, campaignOrderId, onSelect, onClose,
}: {
  clientId?: number;
  orderTypeId?: number | null;
  bonusOrderId?: number;
  campaignOrderId?: number;
  onSelect: (item: Item) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ query: string; items: Item[]; error?: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ q: query, onlyActive: '1' });
    if (clientId != null) params.set('clientId', String(clientId));
    if (orderTypeId) params.set('orderTypeId', String(orderTypeId));
    if (bonusOrderId) params.set('bonusOrderId', String(bonusOrderId));
    if (campaignOrderId) params.set('campaignOrderId', String(campaignOrderId));
    fetch(`/api/items?${params}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) setResult({ query, items: data.slice(0, 20) });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ query, items: [], error: 'Falha ao buscar itens.' });
      });
    return () => controller.abort();
  }, [clientId, orderTypeId, bonusOrderId, campaignOrderId, query]);

  const current = result?.query === query ? result : null;
  return (
    <div className="space-y-2 p-3">
      <div className="flex items-center gap-2">
        <input className="min-w-0 flex-1 rounded border px-2 py-1" placeholder="Pesquisar itens"
          aria-label="Pesquisar itens por SKU ou descrição" value={query}
          onChange={event => { setQuery(event.target.value); setResult(null); }} autoFocus />
        <button type="button" className="rounded border px-2 py-1 text-xs" onClick={onClose}>Fechar</button>
      </div>
      {!current && <p className="text-xs text-gray-500" role="status">Buscando...</p>}
      {current?.error && <p className="text-xs text-red-700" role="alert">{current.error}</p>}
      {current && !current.error && current.items.length === 0 && <p className="text-xs text-gray-500">Nenhum item encontrado.</p>}
      <ul className="max-h-60 divide-y overflow-auto">
        {current?.items.map(item => (
          <li key={item.id}>
            <button type="button" className="flex w-full items-center gap-3 rounded p-2 text-left hover:bg-gray-50"
              onClick={() => onSelect(item)}>
              <ItemThumbnail sku={item.sku} />
              <span>
                <span className="block font-medium">{item.name}</span>
                <span className="text-xs text-gray-600">
                  {item.sku || '-'} · {item.unit || '-'}
                  {item.unitPrice != null && ` · ${item.unitPrice.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ItemThumbnail({ sku }: { sku?: string | null }) {
  if (!sku) return null;
  return (
    <img src={`/api/items/sku/${encodeURIComponent(sku)}/thumbnail`} alt="" width={32} height={32}
      className="h-8 w-8 shrink-0 rounded border object-contain" loading="lazy"
      onError={event => { event.currentTarget.style.visibility = 'hidden'; }} />
  );
}
