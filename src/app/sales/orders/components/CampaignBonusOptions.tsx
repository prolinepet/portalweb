"use client";

import { useState } from 'react';
import { campaignItemValue, campaignItemWeight, moneyCents, type CampaignBonusRequest } from '../../../../lib/campaign-bonus';
import { ItemThumbnail, OrderItemPicker, type CatalogItem } from './OrderItemPicker';

export type BonusCatalogItem = CatalogItem & {
  priceTable?: { nrtabpre: string; descricao: string } | null;
  unitWeightKg?: number | null;
  width?: number | null;
  length?: number | null;
  grammage?: number | null;
  commercialFamily?: { priceBy?: string | null } | null;
};

export type BonusItem = {
  id?: number;
  inventoryItem: BonusCatalogItem;
  quantity: number;
  unitPrice: number;
  width?: number | null;
  length?: number | null;
  grammage?: number | null;
};

export type CampaignChoice = { mode: CampaignBonusRequest['mode']; items: BonusItem[] };

const currency = (value: number) => value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const weight = (value: number) => value.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const control = 'rounded border px-2 py-1 text-xs hover:bg-gray-50 disabled:opacity-50';

export function CampaignBonusOptions({
  bonusValue, discountValue, clientId, orderTypeId, choice, onChange,
}: {
  bonusValue: number;
  discountValue: number;
  clientId: number;
  orderTypeId?: number;
  choice: CampaignChoice | null;
  onChange: (choice: CampaignChoice | null) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [itemError, setItemError] = useState('');
  const items = choice?.items ?? [];

  const setQuantity = (id: number, quantity: number) => {
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2147483647) return;
    onChange({ mode: 'ITEMS', items: items.map(item => item.inventoryItem.id === id ? { ...item, quantity } : item) });
  };

  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <strong className="tabular-nums">Total bônus disponível {currency(bonusValue)}</strong>
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <legend className="sr-only">O que deseja fazer com esse bônus?</legend>
          <span aria-hidden="true">O que deseja fazer com esse bônus?</span>
          <label className="flex items-center gap-2">
            <input type="radio" name="campaign-bonus" checked={choice?.mode === 'DISCOUNT'}
              onChange={() => { setPickerOpen(false); setItemError(''); onChange({ mode: 'DISCOUNT', items }); }} />
            Usar como desconto no pedido
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="campaign-bonus" checked={choice?.mode === 'ITEMS'} disabled={!orderTypeId}
              onChange={() => onChange({ mode: 'ITEMS', items })} />
            Gerar bonificação em itens
          </label>
        </fieldset>
        {choice?.mode === 'ITEMS' && orderTypeId && (
          <button type="button" className={control} onClick={() => { setItemError(''); setPickerOpen(true); }}>Adicionar itens</button>
        )}
        {choice && (
          <button type="button" className="text-xs text-gray-600 underline"
            onClick={() => { setPickerOpen(false); setItemError(''); onChange(null); }}>Limpar escolha</button>
        )}
      </div>
      {!orderTypeId && <p className="text-xs text-gray-500">Selecione o tipo de pedido da venda para buscar os itens.</p>}
      {choice?.mode === 'DISCOUNT' && <p>Desconto de campanha no total do pedido {currency(discountValue)}</p>}
      {choice?.mode === 'ITEMS' && (
        <div className="space-y-2">
          {pickerOpen && orderTypeId && (
            <div className="rounded border">
              <OrderItemPicker<BonusCatalogItem> clientId={clientId} orderTypeId={orderTypeId}
                onClose={() => setPickerOpen(false)}
                onSelect={inventoryItem => {
                  const { width, length, grammage } = inventoryItem;
                  const item = { inventoryItem, width, length, grammage, quantity: 1, unitPrice: Number(inventoryItem.unitPrice) };
                  if (items.some(selected => selected.inventoryItem.id === inventoryItem.id)) {
                    setItemError('Este item já está na bonificação. Ajuste a quantidade na lista.');
                  } else if (!(moneyCents(campaignItemValue(item)) > 0)) {
                    setItemError('Este item não tem valor válido na tabela de preços da venda.');
                  } else {
                    onChange({ mode: 'ITEMS', items: [...items, item] });
                    setPickerOpen(false);
                    setItemError('');
                  }
                }} />
            </div>
          )}
          {itemError && <p className="text-xs text-red-700" role="alert">{itemError}</p>}
          {items.length > 0 && (
            <CampaignBonusItems items={items} bonusValue={bonusValue} discountValue={discountValue} editable
              onQuantityChange={(item, quantity) => setQuantity(item.inventoryItem.id, quantity)}
              onRemove={item => onChange({ mode: 'ITEMS', items: items.filter(row => row.inventoryItem.id !== item.inventoryItem.id) })} />
          )}
        </div>
      )}
    </div>
  );
}

export function CampaignBonusItems({
  items, bonusValue, discountValue, editable, quantityOnBlur = false, onQuantityChange, onRemove,
}: {
  items: BonusItem[];
  bonusValue: number;
  discountValue: number;
  editable: boolean;
  quantityOnBlur?: boolean;
  onQuantityChange: (item: BonusItem, quantity: number) => void;
  onRemove: (item: BonusItem) => void;
}) {
  const itemsValue = moneyCents(items.reduce((sum, item) => sum + campaignItemValue(item), 0));
  const available = moneyCents(bonusValue);
  const exceedsBonus = itemsValue > available;

  return (
    <div className="overflow-x-auto rounded border">
      <table className="w-full text-xs">
        <caption className="sr-only">Itens de bonificação</caption>
        <thead className="bg-gray-50">
          <tr className="text-left">
            {['Item', 'SKU', 'UM', 'Tab. Preço', 'Qtd', 'Peso (KG)', 'Preço', 'Ações'].map(label => (
              <th key={label} scope="col" className="whitespace-nowrap p-2">{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map(item => {
            const { id, name, sku, unit, priceTable } = item.inventoryItem;
            return (
              <tr key={item.id ?? id} className="border-t">
                <td className="p-2"><div className="flex min-w-36 items-center gap-2"><ItemThumbnail sku={sku} />{name}</div></td>
                <td className="p-2">{sku || '-'}</td>
                <td className="p-2">{unit || '-'}</td>
                <td className="whitespace-nowrap p-2" title={priceTable?.descricao}>{priceTable?.nrtabpre || '-'}</td>
                <td className="p-2">
                  <div className="flex items-center gap-1">
                    <button type="button" className={control} aria-label={`Diminuir quantidade de ${name}`}
                      disabled={!editable || item.quantity <= 1} onClick={() => onQuantityChange(item, item.quantity - 1)}>−</button>
                    <input type="number" min={1} max={2147483647} step={1} className="w-16 rounded border p-1 text-center"
                      key={quantityOnBlur ? item.quantity : undefined}
                      aria-label={`Quantidade de ${name}`} disabled={!editable}
                      {...(quantityOnBlur ? {
                        defaultValue: item.quantity,
                        onKeyDown: event => {
                          if (event.key === 'Enter') event.currentTarget.blur();
                        },
                        onBlur: event => {
                          const quantity = event.currentTarget.valueAsNumber;
                          event.currentTarget.value = String(item.quantity);
                          if (quantity !== item.quantity) onQuantityChange(item, quantity);
                        },
                      } : {
                        value: item.quantity, onChange: event => onQuantityChange(item, event.currentTarget.valueAsNumber),
                      })} />
                    <button type="button" className={control} aria-label={`Aumentar quantidade de ${name}`}
                      disabled={!editable || item.quantity >= 2147483647} onClick={() => onQuantityChange(item, item.quantity + 1)}>+</button>
                  </div>
                </td>
                <td className="whitespace-nowrap p-2">{weight(campaignItemWeight(item))}</td>
                <td className="whitespace-nowrap p-2">{currency(item.unitPrice)}</td>
                <td className="p-2">
                  <button type="button" className={control} aria-label={`Excluir ${name} da bonificação`}
                    disabled={!editable} onClick={() => onRemove(item)}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M3 6h18M5 6l1 14h12l1-14M9 6V3h6v3M10 10v6m4-6v6" />
                    </svg>
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="flex flex-wrap justify-end gap-x-4 gap-y-1 border-t p-2 text-xs">
        <span>Total {currency(itemsValue / 100)}</span>
        <span>Total peso {weight(items.reduce((sum, item) => sum + campaignItemWeight(item), 0))} kg</span>
        <span role="status" className={exceedsBonus ? 'text-red-700' : undefined}>
          {exceedsBonus
            ? `Os itens excedem o bônus em ${currency((itemsValue - available) / 100)}.`
            : `Desconto no pedido ${currency(discountValue)}`}
        </span>
        {!exceedsBonus && available - itemsValue > moneyCents(discountValue) && (
          <span>Saldo restante {currency((available - itemsValue - moneyCents(discountValue)) / 100)}</span>
        )}
      </div>
    </div>
  );
}
