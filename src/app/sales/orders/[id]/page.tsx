"use client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { canEditCampaignOrder, isLegacyCampaignDiscount, readStoredBonusItems, type StoredBonusItem } from "../../../../lib/campaign-bonus";
import type { PromotionalCampaignResult } from "../../../../lib/promotional-campaigns";
import { duplicateOrderItemMessage, hasOrderItem } from "../../../../lib/sales-order-item-duplicates";
import { CampaignBonusItems, type BonusCatalogItem, type BonusItem } from "../components/CampaignBonusOptions";
import { OrderItemPicker } from "../components/OrderItemPicker";
import { SalesOrderItemCard, SalesOrderItemRow, supportsSheetDims, supportsCoreDims } from "../components/SalesOrderItemRow";

type InventoryItem = {
  id: number;
  sku?: string | null;
  name: string;
  unit?: string | null;
  commercialFamily?: { id: number; description?: string | null; name?: string | null; priceBy?: string | null } | null;
  unitPrice?: number | null;
  priceTable?: { id: number; nrtabpre: string; descricao: string } | null;
  unitWeightKg?: number | null;
  width?: number | null;
  length?: number | null;
  grammage?: number | null;
};

type OrderType = { id: number; codtipoped: number; kind?: 'VENDA' | 'BONIFICACAO' | 'AMOSTRA' | null; descricao: string; situacao: number };

type OrderItem = {
  id: number;
  name: string;
  sku?: string | null;
  unit?: string | null;
  quantity: number;
  unitPrice: number;
  discountPct: number;
  discountValue: number;
  width?: number | null;
  length?: number | null;
  grammage?: number | null;
  diameter?: number | null;
  tube?: number | null;
  inventoryItem?: InventoryItem | null;
  creases?: Record<string, number> | null;
  clientOrderNumber?: string | null;
  clientOrderItemNumber?: number | null;
  itemDeliveryDate?: string | Date | null;
  internalResin?: boolean;
  externalResin?: boolean;
};

type SalesOrder = {
  id: number;
  code: string;
  status: string;
  orderDate: string;
  customerName: string;
  customerDoc?: string | null;
  clientId?: number | null;
  orderTypeId?: number | null;
  paymentTerms?: string | null;
  deliveryDate?: string | null;
  notes?: string | null;
  subtotal: number;
  discountTotal: number;
  total: number;
  items?: OrderItem[];
  entity?: { name: string; cnpj: string } | null;
  lastTaxSimulation?: string | null;
  totalWithTax?: number;
  totalInvoiced?: number;
  erpOrderNumber?: string | null;
  triangularCustomerName?: string | null;
  triangularCustomerDoc?: string | null;
  promotionalCampaign?: PromotionalCampaignResult | null;
  bonusPriceTable?: BonusCatalogItem['priceTable'];
  campaignUse?: {
    campaignDescription: string;
    availableCents: number;
    usedCents: number;
    orderDiscountCents: number;
    bonusItems?: StoredBonusItem[] | null;
    bonusOrder?: {
      id: number; code: string; status: string; erpOrderNumber?: string | null;
      items: (Pick<OrderItem, 'id' | 'name' | 'sku' | 'unit' | 'quantity' | 'unitPrice' | 'width' | 'length' | 'grammage'> & {
        inventoryItemId?: number | null;
        inventoryItem?: Pick<BonusCatalogItem, 'unitWeightKg' | 'commercialFamily'> | null;
      })[];
    } | null;
  } | null;
  campaignOrigin?: {
    campaignDescription: string;
    availableCents: number;
    usedCents: number;
    order: { id: number; code: string; status: string; erpOrderNumber?: string | null };
  } | null;
};

type SalesOrderInvoice = {
  id: number;
  invoiceNumber: string;
  issueDate: string;
  totalValue: number;
  totalWeight: number;
  danfeFileName?: string | null;
  xmlFileName?: string | null;
};

const ICON_BTN = "inline-flex items-center justify-center w-8 h-8 bg-white border border-gray-300 rounded shadow-sm hover:bg-gray-50 text-gray-700";

const isDeletableStatus = (status?: string) => {
  const s = (status || '').trim().toUpperCase();
  return s === 'OPEN' || s === 'ORÇAMENTO' || s === 'ORCAMENTO' || s.includes('ERRO') || s.includes('ERROR');
};

const isEditableStatus = isDeletableStatus;

const minChars = 1;

// SalesOrderItemRow component replaced by import

const AsyncSelect = ({ 
  label, 
  value, 
  onChange, 
  onSelectObj,
  fetchUrl, 
  placeholder,
  renderOption,
  getLabel,
  onBlur
}: { 
  label: string; 
  value: string; 
  onChange: (val: string) => void;
  onSelectObj?: (obj: any) => void;
  fetchUrl: (q: string) => string; 
  placeholder?: string;
  renderOption: (item: any) => React.ReactNode;
  getLabel: (item: any) => string;
  onBlur?: () => void;
}) => {
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState<any[]>([]);
  const wrapperRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const handleSearch = async (q: string) => {
    onChange(q);
    if (q.length < minChars) { setOpts([]); return; }
    try {
      const res = await fetch(fetchUrl(q));
      if (res.ok) {
        const data = await res.json();
        setOpts(Array.isArray(data) ? data : []);
        setOpen(true);
      }
    } catch { }
  };

  return (
    <div className="relative" ref={wrapperRef}>
      <span className="text-gray-600">{label}</span>
      <input 
        className="mt-1 w-full px-2 py-1 border rounded" 
        value={value} 
        onChange={(e) => handleSearch(e.target.value)}
        onBlur={onBlur}
        onFocus={() => { 
           if (value.length >= minChars && opts.length === 0) {
             handleSearch(value);
           }
           setOpen(true); 
        }}
        placeholder={placeholder}
      />
      {open && opts.length > 0 && (
        <ul className="absolute z-50 w-full bg-white border rounded shadow-lg max-h-60 overflow-auto mt-1">
          {opts.map((item, idx) => (
            <li 
              key={idx} 
              className="px-3 py-2 hover:bg-gray-100 cursor-pointer text-sm"
              onClick={() => {
                const txt = getLabel(item);
                onChange(txt);
                if (onSelectObj) onSelectObj(item);
                setOpen(false);
              }}
            >
              {renderOption(item)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

function familyName(it: OrderItem): string {
  const cf: any = it.inventoryItem?.commercialFamily;
  let fam = String(cf?.description || cf?.name || '').trim();
  if (!fam) {
    const name = (it.name || '').toUpperCase();
    if (name.includes('CHAPA') || name.includes('CHAPAS')) fam = 'CHAPAS';
    else if (name.includes('MIOL')) fam = 'MIOLO';
    else fam = 'Outras famílias';
  }
  return fam.toUpperCase();
}

// Helpers moved to shared component


function statusChipStyle(s?: string): string {
  const v = (s || '').trim();
  switch (v) {
    case 'Orçamento':
    case 'OPEN':
      return 'bg-yellow-100 text-yellow-800 border border-yellow-300';
    case 'Aguardando Integração':
      return 'bg-amber-100 text-amber-800 border border-amber-300';
    case 'Integrado':
      return 'bg-blue-100 text-blue-800 border border-blue-300';
    case 'Erro na integração':
      return 'bg-red-100 text-red-800 border border-red-300';
    case 'Expedido':
      return 'bg-emerald-100 text-emerald-800 border border-emerald-300';
    default:
      return 'bg-gray-100 text-gray-800 border border-gray-300';
  }
}

function statusLabelPt(s?: string): string {
  const v = (s || '').trim().toUpperCase();
  switch (v) {
    case 'OPEN':
      return 'Orçamento';
    case 'AGUARDANDO INTEGRAÇÃO':
    case 'AGUARDANDO INTEGRACAO':
    case 'AWAITING INTEGRATION':
      return 'Aguardando Integração';
    case 'INTEGRADO':
    case 'INTEGRATED':
      return 'Integrado';
    case 'ERRO NA INTEGRAÇÃO':
    case 'ERRO NA INTEGRACAO':
    case 'INTEGRATION ERROR':
      return 'Erro na integração';
    case 'EM FILA PRODUÇÃO':
    case 'EM FILA PRODUCAO':
      return 'Em fila produção';
    case 'EM PRODUÇÃO':
    case 'EM PRODUCAO':
      return 'Em produção';
    case 'PRODUZIDO/ESTOCADO':
      return 'Produzido/Estocado';
    case 'FATURADO':
      return 'Faturado';
    case 'EXPEDIDO':
    case 'SHIPPED':
      return 'Expedido';
    case 'CANCELADO':
      return 'Cancelado';
    default:
      return s || '—';
  }
}

function translateHistoryMessageLabel(m: string): string {
  const raw = String(m ?? '');
  const trimmed = raw.trimStart();
  const prefixMatch = trimmed.match(/^([A-Z_]+)\s*:\s*/i);
  if (!prefixMatch) return raw;
  const prefixRaw = String(prefixMatch[1] || '').trim().toUpperCase();
  let translated = prefixRaw;
  if (prefixRaw === 'ERROR') translated = 'ERRO';
  else if (prefixRaw === 'INFORMATION' || prefixRaw === 'INFO') translated = 'INFORMAÇÃO';
  else if (prefixRaw === 'WARNING' || prefixRaw === 'WARN') translated = 'AVISO';
  if (translated === prefixRaw) return raw;
  const startIdx = raw.indexOf(prefixMatch[1] as string);
  if (startIdx < 0) return raw;
  const afterPrefixIdx = startIdx + (prefixMatch[1] as string).length;
  const rest = raw.slice(afterPrefixIdx);
  return raw.slice(0, startIdx) + translated + rest;
}

function isoToBrDate(iso: string): string {
  const s = String(iso || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return s;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function brToIsoDate(br: string): string | null {
  const s = String(br || '').trim();
  const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  const dd = Number(m[1]);
  const mm = Number(m[2]);
  const yyyy = Number(m[3]);
  if (!Number.isFinite(dd) || !Number.isFinite(mm) || !Number.isFinite(yyyy)) return null;
  if (yyyy < 1900 || yyyy > 2200) return null;
  if (mm < 1 || mm > 12) return null;
  if (dd < 1 || dd > 31) return null;
  const dt = new Date(yyyy, mm - 1, dd);
  if (dt.getFullYear() !== yyyy || dt.getMonth() !== mm - 1 || dt.getDate() !== dd) return null;
  const isoMm = String(mm).padStart(2, '0');
  const isoDd = String(dd).padStart(2, '0');
  return `${String(yyyy).padStart(4, '0')}-${isoMm}-${isoDd}`;
}

export default function SalesOrderMaintenancePage() {
  const params = useParams() as any;
  const idParam = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const idKey = String(idParam ?? '').trim();
  const numericId = Number.isFinite(Number(idKey)) ? Math.trunc(Number(idKey)) : null;
  const router = useRouter();
  const { data: session } = useSession();
  const [order, setOrder] = useState<SalesOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showFeaturesFor, setShowFeaturesFor] = useState<number | null>(null);
  const [headerCollapsed, setHeaderCollapsed] = useState(false);
  const headerCollapsedTouchedRef = useRef(false);
  const [hdrDraft, setHdrDraft] = useState<{ paymentTerms?: string; deliveryDate?: string; customerName?: string; customerDoc?: string; triangularCustomerName?: string; triangularCustomerDoc?: string; orderTypeId?: number | null }>({});
  const [deliveryDateBr, setDeliveryDateBr] = useState('');
  const [hdrCustomerId, setHdrCustomerId] = useState<number | null>(null);
  const [isHeaderEditing, setIsHeaderEditing] = useState(false);
  const [addingItems, setAddingItems] = useState(false);
  const [searchHistItemDiscount, setSearchHistItemDiscount] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<InventoryItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchTermRef = useRef('');
  useEffect(() => {
    searchTermRef.current = searchTerm;
  }, [searchTerm]);
  const [showHistory, setShowHistory] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [integrating, setIntegrating] = useState(false);
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [savingNotes, setSavingNotes] = useState(false);
  const [checkingEdit, setCheckingEdit] = useState(false);
  const [erpModalOpen, setErpModalOpen] = useState(false);
  const [erpModalTitle, setErpModalTitle] = useState('');
  const [erpModalMessages, setErpModalMessages] = useState<string[]>([]);
  const [orderItems, setOrderItems] = useState<OrderItem[]>([]);
  const pendingItemChanges = useRef(new Map<number, OrderItem>());
  const itemSaveQueue = useRef(Promise.resolve());
  const [hasPendingItemChanges, setHasPendingItemChanges] = useState(false);
  const [addingBonusItems, setAddingBonusItems] = useState(false);
  const [savingBonusItems, setSavingBonusItems] = useState(false);
  const savingBonusRef = useRef(false);
  const [bonusEditError, setBonusEditError] = useState('');
  const [linkedOrderTypes, setLinkedOrderTypes] = useState<OrderType[]>([]);
  const [linkedOrderTypesLoading, setLinkedOrderTypesLoading] = useState(false);
  const [paymentTermsOptions, setPaymentTermsOptions] = useState<any[]>([]);
  const [paymentTermsLoading, setPaymentTermsLoading] = useState(false);
  const isCpfCustomer = useMemo(() => {
    const docDigits = String((order as any)?.customerDoc || "").replace(/\D/g, "");
    return docDigits.length === 11;
  }, [order]);
  const userDocDigits = useMemo(() => {
    return String((session?.user as any)?.doc || "").replace(/\D/g, "");
  }, [session?.user]);
  const isSelfCustomer = useMemo(() => {
    const customerDigits = String((order as any)?.customerDoc || "").replace(/\D/g, "");
    if (!customerDigits || !userDocDigits) return false;
    return customerDigits === userDocDigits;
  }, [order, userDocDigits]);

  useEffect(() => {
    if (!isCpfCustomer && !isSelfCustomer) return;
    setSearchHistItemDiscount(false);
  }, [isCpfCustomer, isSelfCustomer]);

  const hasCampaignUse = Boolean(order?.campaignUse || order?.campaignOrigin);
  const campaignSale = order?.campaignOrigin?.order;
  const linkedBonus = order?.campaignUse?.bonusOrder;
  const storedBonus = readStoredBonusItems(order?.campaignUse?.bonusItems);
  const hasBonusItems = Boolean(linkedBonus || storedBonus);
  const campaignUse = order?.campaignUse ?? order?.campaignOrigin;
  const bonusExceeded = Boolean((hasBonusItems || campaignSale) && campaignUse &&
    campaignUse.usedCents > campaignUse.availableCents);
  const sendsWithSale = Boolean(campaignSale && !campaignSale.erpOrderNumber &&
    !/^(INTEGRADO|INTEGRATED|EXPEDIDO|FATURADO)$/i.test(campaignSale.status.trim()));
  const canSendToErp = !sendsWithSale && !hasPendingItemChanges && (!hasBonusItems || !bonusExceeded) && isEditableStatus(order?.status);
  const canEditOrder = hasCampaignUse
    ? Boolean(order && canEditCampaignOrder(order) && (!campaignSale || canEditCampaignOrder(campaignSale)) &&
      (!linkedBonus || canEditCampaignOrder(linkedBonus)) &&
      (!order.campaignUse || !isLegacyCampaignDiscount({
        ...order.campaignUse, bonusOrderId: linkedBonus?.id,
      })))
    : isEditableStatus(order?.status);
  const editButtonDisabled = checkingEdit || (!isEditableStatus(order?.status) && statusLabelPt(order?.status) !== 'Integrado');
  const canEditCommercialHeader = isHeaderEditing && !hasCampaignUse;
  const canEditItems = canEditOrder || (!hasCampaignUse && isHeaderEditing);
  const canAddItems = canEditItems && !campaignSale && !hasPendingItemChanges && !savingBonusItems;
  const canEditBonusItems = hasBonusItems && canEditOrder && isHeaderEditing &&
    !hasPendingItemChanges && !savingBonusItems;
  const bonusItems: BonusItem[] = storedBonus ? storedBonus.map(item => ({
    ...item,
    id: item.inventoryItemId,
    inventoryItem: {
      id: item.inventoryItemId, name: item.name, sku: item.sku, unit: item.unit,
      unitWeightKg: item.unitWeightKg, commercialFamily: { priceBy: item.priceBy }, priceTable: order?.bonusPriceTable,
    },
  })) : (linkedBonus?.items ?? []).map(item => ({
    ...item,
    inventoryItem: {
      ...item.inventoryItem,
      id: item.inventoryItemId ?? -item.id,
      name: item.name,
      sku: item.sku,
      unit: item.unit,
      priceTable: order?.bonusPriceTable,
    },
  }));

  useEffect(() => {
    if (isHeaderEditing) return;
    setAddingBonusItems(false);
    setBonusEditError('');
  }, [isHeaderEditing]);
  const effectiveOrderTypeId =
    hdrDraft.orderTypeId != null
      ? Number(hdrDraft.orderTypeId)
      : (order as any)?.orderTypeId != null
      ? Number((order as any).orderTypeId)
      : null;
  const hasSelectedOrderType = !!(
    effectiveOrderTypeId &&
    Number.isFinite(effectiveOrderTypeId) &&
    effectiveOrderTypeId > 0
  );
  const isOrderTypeRequired = linkedOrderTypes.length > 0;
  const selectedOrderType = useMemo(() => {
    const oid = hasSelectedOrderType && effectiveOrderTypeId ? Number(effectiveOrderTypeId) : null;
    if (!oid || !Number.isFinite(oid) || oid <= 0) return null;
    return (linkedOrderTypes || []).find((ot) => Number(ot.id) === oid) || null;
  }, [effectiveOrderTypeId, hasSelectedOrderType, linkedOrderTypes]);
  const isFreePaymentTermsOrderType =
    selectedOrderType?.kind === 'BONIFICACAO' || selectedOrderType?.kind === 'AMOSTRA';

  useEffect(() => {
    if (!isFreePaymentTermsOrderType) return;
    setHdrDraft((d) => ({ ...d, paymentTerms: '' }));
  }, [isFreePaymentTermsOrderType]);

  // Billing History
  const [showBilling, setShowBilling] = useState(false);
  const [invoices, setInvoices] = useState<SalesOrderInvoice[]>([]);
  const [loadingInvoices, setLoadingInvoices] = useState(false);

  useEffect(() => {
    setDeliveryDateBr(isoToBrDate(hdrDraft.deliveryDate ?? ''));
  }, [hdrDraft.deliveryDate]);

  const loadLinkedOrderTypesForClient = async (clientId: number | null) => {
    if (!clientId || !Number.isFinite(clientId) || clientId <= 0) {
      setLinkedOrderTypes([]);
      setHdrDraft((d) => ({ ...d, orderTypeId: null }));
      return;
    }
    setLinkedOrderTypesLoading(true);
    try {
      const res = await fetch(`/api/base/clients/${encodeURIComponent(String(clientId))}/order-types`, { cache: 'no-store' });
      const data = await res.json().catch(() => []);
      const list = Array.isArray(data) ? (data as OrderType[]) : [];
      const active = list.filter((ot) => ot && ot.situacao === 1);
      setLinkedOrderTypes(active);
      setHdrDraft((d) => {
        if (active.length === 0) return d;
        const current = d.orderTypeId ?? null;
        const stillValid = current && active.some((ot) => Number(ot.id) === Number(current));
        if (stillValid) return d;
        if (!current && active.length === 1) return { ...d, orderTypeId: Number(active[0].id) };
        return { ...d, orderTypeId: null };
      });
    } catch {
      setLinkedOrderTypes([]);
      setHdrDraft((d) => ({ ...d, orderTypeId: null }));
    } finally {
      setLinkedOrderTypesLoading(false);
    }
  };

  useEffect(() => {
    loadLinkedOrderTypesForClient(hdrCustomerId);
  }, [hdrCustomerId]);

  const paymentTermLabel = useCallback((pt: any): string => {
    const code = pt?.code;
    const desc = pt?.description;
    if (code == null && desc == null) return '';
    if (code == null) return String(desc || '').trim();
    return `[${code}] ${String(desc || '').trim()}`.trim();
  }, []);

  const loadPaymentTermsForClient = useCallback(async (clientId: number | null) => {
    if (!clientId || !Number.isFinite(clientId) || clientId <= 0) {
      setPaymentTermsOptions([]);
      setHdrDraft((d) => ({ ...d, paymentTerms: '' }));
      return;
    }
    setPaymentTermsLoading(true);
    try {
      const res = await fetch(`/api/base/payment-terms?clientId=${clientId}`, { cache: 'no-store' });
      const data = await res.json().catch(() => []);
      const list = Array.isArray(data) ? data : [];
      setPaymentTermsOptions(list);
      const labels = list.map(paymentTermLabel).filter(Boolean);
      setHdrDraft((d) => {
        const current = String(d.paymentTerms || '');
        const stillValid = current && labels.includes(current);
        if (stillValid) return d;
        return { ...d, paymentTerms: labels[0] || '' };
      });
    } catch {
      setPaymentTermsOptions([]);
      setHdrDraft((d) => ({ ...d, paymentTerms: '' }));
    } finally {
      setPaymentTermsLoading(false);
    }
  }, [paymentTermLabel]);

  useEffect(() => {
    loadPaymentTermsForClient(hdrCustomerId);
  }, [hdrCustomerId, loadPaymentTermsForClient]);

  const loadInvoices = async () => {
    const oid = order?.id ?? numericId;
    if (!oid) return;
    setLoadingInvoices(true);
    try {
      const res = await fetch(`/api/sales/orders/${oid}/invoices`);
      if (res.ok) {
        const data = await res.json();
        setInvoices(Array.isArray(data) ? data : []);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoadingInvoices(false);
    }
  };

  const openErpModal = (title: string, messages: string[]) => {
    setErpModalTitle(String(title || 'Retorno ERP'));
    setErpModalMessages(Array.isArray(messages) ? messages.map((m) => String(m)).filter((m) => m.trim().length > 0) : []);
    setErpModalOpen(true);
  };

  const extractErpMessages = (data: any): string[] => {
    if (!data) return [];
    if (Array.isArray(data?.messages)) return data.messages.map((m: any) => String(m));
    const rows = Array.isArray(data?.RowErrors) ? data.RowErrors : [];
    const out: string[] = [];
    for (const it of rows) {
      const sub = String(it?.ErrorSubType || '').trim();
      const desc = String(it?.ErrorDescription || '').trim();
      if (sub || desc) out.push(`${sub || 'ERRO'}: ${desc || '-'}`);
    }
    return out;
  };

  const handleSimulateTaxes = async () => {
    if (!order) return;
    setSimulating(true);
    try {
      const res = await fetch(`/api/sales/orders/${order.id}/simulate-tax`, { method: 'POST' });
      if (!res.ok) {
        const err = await res.json().catch(() => ({} as any));
        if (err?.payloadSent) console.error('Payload falha simulação:', err.payloadSent);
        const msgs = extractErpMessages(err);
        openErpModal(err?.error ? `Erro na simulação: ${String(err.error)}` : 'Erro na simulação', msgs.length ? msgs : ['Verifique o histórico de situação.']);
        return;
      }
      const data = await res.json();
      console.log('Simulation result:', data);
      const msgs = extractErpMessages(data);
      
      if (data && data.vltotcomimp !== undefined) {
         await refreshOrder();
         openErpModal('Simulação realizada', msgs.length ? msgs : [`Total com Impostos: ${Number(data.vltotcomimp).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`]);
      } else if (msgs.length > 0) {
         openErpModal('Erros retornados pelo ERP', msgs);
      } else {
         openErpModal('Retorno inesperado da simulação', ['Campo vltotcomimp não encontrado. Verifique o console (F12).']);
      }
    } catch (e: any) {
      openErpModal('Erro na simulação', [String(e?.message || e)]);
    } finally {
      setSimulating(false);
    }
  };

  const handleMirrorPdf = async () => {
    if (!order) return;
    const items = order.items || orderItems || [];
    if (items.length === 0) {
      alert('Adicione pelo menos um item para gerar o PDF.');
      return;
    }
    setGeneratingPdf(true);
    try {
      const blobToBase64 = async (blob: Blob): Promise<string> => {
        const ab = await blob.arrayBuffer();
        const bytes = new Uint8Array(ab);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
      };

      const loadSvgAsPngBase64 = async (src: string, targetWidth: number): Promise<{ mime: string; base64: string } | null> => {
        try {
          const svgText = await fetch(src, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''));
          if (!svgText) return null;
          const blob = new Blob([svgText], { type: 'image/svg+xml' });
          const url = URL.createObjectURL(blob);
          try {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = () => reject(new Error('Falha ao carregar SVG'));
              el.src = url;
            });
            const w = img.naturalWidth || img.width || 1;
            const h = img.naturalHeight || img.height || 1;
            const cw = Math.max(1, Math.round(targetWidth));
            const ch = Math.max(1, Math.round((targetWidth * h) / w));
            const canvas = document.createElement('canvas');
            canvas.width = cw;
            canvas.height = ch;
            const ctx = canvas.getContext('2d');
            if (!ctx) return null;
            ctx.clearRect(0, 0, cw, ch);
            ctx.drawImage(img, 0, 0, cw, ch);
            const png = await new Promise<Blob>((resolve, reject) => {
              canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha ao gerar PNG'))), 'image/png');
            });
            const base64 = await blobToBase64(png);
            return { mime: 'image/png', base64 };
          } finally {
            URL.revokeObjectURL(url);
          }
        } catch {
          return null;
        }
      };

      const loadThumbAsJpegBase64 = async (sku: string, size: number): Promise<{ sku: string; mime: string; base64: string } | null> => {
        const s = String(sku || '').trim();
        if (!s) return null;
        try {
          const res = await fetch(`/api/items/sku/${encodeURIComponent(s)}/thumbnail`, { cache: 'no-store' });
          if (!res.ok) return null;
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          try {
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = () => reject(new Error('Falha ao carregar imagem'));
              el.src = url;
            });
            const w = img.naturalWidth || img.width || 1;
            const h = img.naturalHeight || img.height || 1;
            const canvas = document.createElement('canvas');
            canvas.width = size;
            canvas.height = size;
            const ctx = canvas.getContext('2d');
            if (!ctx) return null;
            const scale = Math.min(size / w, size / h);
            const dw = Math.max(1, Math.round(w * scale));
            const dh = Math.max(1, Math.round(h * scale));
            const dx = Math.round((size - dw) / 2);
            const dy = Math.round((size - dh) / 2);
            ctx.clearRect(0, 0, size, size);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, size, size);
            ctx.drawImage(img, dx, dy, dw, dh);
            const out = await new Promise<Blob>((resolve, reject) => {
              canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha ao gerar JPEG'))), 'image/jpeg', 0.85);
            });
            const base64 = await blobToBase64(out);
            return { sku: s, mime: 'image/jpeg', base64 };
          } finally {
            URL.revokeObjectURL(url);
          }
        } catch {
          return null;
        }
      };

      const logo = await loadSvgAsPngBase64('/icons/logo-prolinepet.svg', 520);
      const skuList = Array.from(
        new Set(
          items
            .map((it) => String((it.sku ?? it.inventoryItem?.sku) || '').trim())
            .filter(Boolean)
        )
      );
      const thumbs = (await Promise.all(skuList.map((sku) => loadThumbAsJpegBase64(sku, 96)))).filter(Boolean);

      const payload = {
        id: order.id,
        code: order.code ?? null,
        orderDate: order.orderDate ?? null,
        customerName: order.customerName || '',
        customerDoc: order.customerDoc ?? null,
        triangularCustomerName: order.triangularCustomerName ?? null,
        triangularCustomerDoc: order.triangularCustomerDoc ?? null,
        orderTypeId: (order as any)?.orderTypeId ?? order.orderTypeId ?? null,
        paymentTerms: order.paymentTerms ?? null,
        deliveryDate: order.deliveryDate ?? null,
        notes: order.notes ?? null,
        campaignDiscount: (order.campaignUse?.orderDiscountCents ?? 0) / 100,
        entity: order.entity ? { name: order.entity.name, cnpj: order.entity.cnpj } : null,
        logo,
        thumbs,
        items: items.map((it) => ({
          sku: it.sku ?? it.inventoryItem?.sku ?? null,
          name: it.name || '',
          unit: it.unit ?? null,
          quantity: Number(it.quantity || 0),
          unitPrice: Number(it.unitPrice || 0),
          discountPct: Number(it.discountPct || 0),
          ...(hasCampaignUse ? {
            lineBase: lineBase(it), lineTotal: Math.max(0, lineBase(it) - lineDiscount(it)),
          } : {}),
          priceTable: it.inventoryItem?.priceTable
            ? { nrtabpre: it.inventoryItem.priceTable.nrtabpre, descricao: it.inventoryItem.priceTable.descricao }
            : null,
        })),
      };

      const res = await fetch('/api/sales/orders/mirror-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || 'Falha ao gerar PDF');
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const win = window.open(url, '_blank', 'noopener,noreferrer');
      if (!win) {
        const a = document.createElement('a');
        a.href = url;
        a.download = 'espelho-pedido.pdf';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e: any) {
      alert(e?.message || String(e));
    } finally {
      setGeneratingPdf(false);
    }
  };

  const searchClientItems = useCallback(async (term: string) => {
    if (isOrderTypeRequired && !hasSelectedOrderType) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    setSearchLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('q', term);
      params.set('onlyActive', '1');
      if (hdrCustomerId) {
        params.set('clientId', String(hdrCustomerId));
      } else if (order?.customerDoc) {
        params.set('customerDoc', order.customerDoc);
      } else if (order?.customerName) {
        params.set('customerName', order.customerName);
      }
      if (hasSelectedOrderType && effectiveOrderTypeId) {
        params.set('orderTypeId', String(Math.trunc(effectiveOrderTypeId)));
      }
      
      const res = await fetch(`/api/items?${params.toString()}`);
      if (res.ok) {
        let data = await res.json();
        
        const lower = term.toLowerCase();
        data = data.filter((it: any) => 
          it.name.toLowerCase().includes(lower) || 
          (it.sku && it.sku.toLowerCase().includes(lower))
        );
        
        setSearchResults(data.slice(0, 20));
      }
    } catch (e) {
      console.error(e);
      setSearchResults([]);
    } finally {
      setSearchLoading(false);
    }
  }, [
    effectiveOrderTypeId,
    hasSelectedOrderType,
    hdrCustomerId,
    isOrderTypeRequired,
    order?.customerDoc,
    order?.customerName,
  ]);

  useEffect(() => {
    if (!addingItems) return;
    searchClientItems(searchTermRef.current);
  }, [addingItems, hdrCustomerId, effectiveOrderTypeId, hasSelectedOrderType, isOrderTypeRequired, searchClientItems]);

  const addItemToOrder = async (item: InventoryItem) => {
    if (!order || !canAddItems) return;
    if (hasOrderItem(order.items || [], { inventoryItem: item })) {
      alert(duplicateOrderItemMessage);
      return;
    }
    try {
      let histDiscountPct = 0;
      let histDiscountValue = 0;
      const clientId = hdrCustomerId ?? ((order as any)?.clientId != null ? Number((order as any).clientId) : null);
      if (searchHistItemDiscount && clientId) {
        try {
          const res = await fetch(
            `/api/sales/orders/last-item-discount?clientId=${encodeURIComponent(String(clientId))}&inventoryItemId=${encodeURIComponent(String(item.id))}`,
            { cache: 'no-store' }
          );
          if (res.ok) {
            const j = await res.json().catch(() => null as any);
            histDiscountPct = Number(j?.discountPct ?? 0) || 0;
            histDiscountValue = Number(j?.discountValue ?? 0) || 0;
          }
        } catch {}
      }

      const payload = {
        orderId: order.id,
        inventoryItemId: item.id,
        name: item.name,
        sku: item.sku,
        unit: item.unit,
        quantity: 1,
        unitPrice: item.unitPrice ?? 0,
        discountPct: histDiscountPct,
        discountValue: histDiscountValue,
        width: item.width,
        length: item.length,
        grammage: item.grammage
      };
      
      const res = await fetch('/api/sales/orders/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Falha ao adicionar item');
      }
      
      setAddingItems(false);
      setSearchTerm('');
      await refreshOrder();
    } catch (e: any) {
      alert(e?.message || String(e));
    }
  };

  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    const hardTimeout = setTimeout(() => {
      setError((prev) => prev ?? 'Tempo limite ao carregar o pedido. Tente novamente.');
      setLoading(false);
      controller.abort();
    }, 30000);

    const clearTimers = () => {
      clearTimeout(timeout);
      clearTimeout(hardTimeout);
    };

    const load = async () => {
      if (!idKey) {
        setError('ID do pedido inválido na URL');
        setLoading(false);
        clearTimers();
        return;
      }

      setLoading(true);
      setError(null);

      try {
        const res = await fetch(`/api/sales/orders/${encodeURIComponent(idKey)}`, { cache: 'no-store', signal: controller.signal });

        if (!res.ok) {
          let msg = `Falha ao carregar pedido (HTTP ${res.status})`;
          try {
            const body = await res.json();
            if (body && typeof body.error === 'string') {
              msg = body.error;
            }
          } catch {
          }
          setError(msg);
          setOrder(null);
          setOrderItems([]);
          clearTimers();
          return;
        }

        const data: SalesOrder = await res.json();
        let nextItems: OrderItem[] = (data.items || []).map((it: any) => ({
          ...it,
          discountPct: Number(it?.discountPct ?? 0) || 0,
          discountValue: Number(it?.discountValue ?? 0) || 0,
        }));
        const clientIdForPricing = (data as any)?.clientId != null ? Number((data as any).clientId) : null;
        const orderTypeIdForPricing = (data as any)?.orderTypeId != null ? Number((data as any).orderTypeId) : null;
        if (
          clientIdForPricing &&
          Number.isFinite(clientIdForPricing) &&
          clientIdForPricing > 0 &&
          orderTypeIdForPricing &&
          Number.isFinite(orderTypeIdForPricing) &&
          orderTypeIdForPricing > 0 &&
          nextItems.length > 0
        ) {
          try {
            const invIds = Array.from(
              new Set(
                nextItems
                  .map((it: any) => Number(it?.inventoryItemId ?? it?.inventoryItem?.id))
                  .filter((n: any) => Number.isFinite(n) && n > 0)
              )
            );
            if (invIds.length > 0) {
              const params = new URLSearchParams();
              params.set('clientId', String(Math.trunc(clientIdForPricing)));
              params.set('orderTypeId', String(Math.trunc(orderTypeIdForPricing)));
              params.set('ids', invIds.join(','));
              const pRes = await fetch(`/api/items?${params.toString()}`, { cache: 'no-store', signal: controller.signal });
              if (pRes.ok) {
                const pArr = await pRes.json().catch(() => []);
                const map = new Map<number, any>();
                for (const it of Array.isArray(pArr) ? pArr : []) {
                  const id = Number((it as any)?.id);
                  if (!Number.isFinite(id) || id <= 0) continue;
                  map.set(id, it);
                }
                nextItems = nextItems.map((it: any) => {
                  const invId = Number(it?.inventoryItemId ?? it?.inventoryItem?.id);
                  if (!Number.isFinite(invId) || invId <= 0) return it;
                  const allowed = map.get(invId);
                  if (!allowed) return it;
                  const mergedInv: InventoryItem | null = ({ ...(it.inventoryItem || {}), ...(allowed as any) } as InventoryItem);
                  const nextUnitPrice =
                    !Number.isFinite(Number(it.unitPrice)) || Number(it.unitPrice) === 0
                      ? Number((allowed as any)?.unitPrice ?? it.unitPrice ?? 0)
                      : it.unitPrice;
                  return { ...it, unitPrice: nextUnitPrice, inventoryItem: mergedInv };
                });
              }
            }
          } catch {
          }
        }
        setOrder(data);
        setOrderItems(nextItems);
        setHdrCustomerId((data as any)?.clientId != null ? Number((data as any).clientId) : null);
        setHdrDraft({
          paymentTerms: data.paymentTerms || '',
          deliveryDate: data.deliveryDate ? new Date(data.deliveryDate).toISOString().slice(0, 10) : '',
          customerName: data.customerName || '',
          customerDoc: data.customerDoc || '',
          orderTypeId: (data as any)?.orderTypeId != null ? Number((data as any).orderTypeId) : null,
          triangularCustomerName: data.triangularCustomerName || '',
          triangularCustomerDoc: data.triangularCustomerDoc || ''
        });

        if (((data as any)?.clientId == null) && data.customerDoc) {
          try {
            const docDigits = String(data.customerDoc || '').replace(/\D+/g, '');
            if (docDigits) {
              const cRes = await fetch(`/api/base/clients?q=${encodeURIComponent(docDigits)}`, { cache: 'no-store', signal: controller.signal });
              const cArr = await cRes.json();
              if (Array.isArray(cArr)) {
                const match = cArr.find((x: any) => String(x?.doc || '').replace(/\D+/g, '') === docDigits) || cArr[0];
                if (match?.id) setHdrCustomerId(Number(match.id));
              }
            }
          } catch {}
        }
      } catch (e: any) {
        if (e?.name === 'AbortError') {
          setError('Tempo limite ao carregar o pedido. Tente novamente.');
        } else {
          setError(e?.message || String(e));
        }
      } finally {
        setLoading(false);
        clearTimers();
      }
    };

    load();

    return () => {
      clearTimers();
      controller.abort();
    };
  }, [idKey]);

  useEffect(() => {
    if (!order) return;
    if (headerCollapsedTouchedRef.current) return;
    const docDigits = String((order as any)?.customerDoc || "").replace(/\D/g, "");
    if (docDigits.length !== 11) return;
    setHeaderCollapsed(true);
    setSearchHistItemDiscount(false);
  }, [order]);

  const fmtCurrency = (n: number | undefined) => (n ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const fmtNumber = (n: number | undefined) => (n ?? 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtInt = (n: number | undefined) => Math.round(n ?? 0).toLocaleString('pt-BR', { maximumFractionDigits: 0 });

  const computeWeightKg = (it: OrderItem): number => {
    const unitWeight = Number((it as any)?.inventoryItem?.unitWeightKg ?? 0);
    const qty = it.quantity ?? 0;
    if (Number.isFinite(unitWeight) && unitWeight > 0 && Number.isFinite(qty) && qty > 0) {
      return unitWeight * qty;
    }
    // Aplicar fórmula para itens que têm medidas de chapa
    const hasDims = supportsSheetDims(it);
    if (hasDims) {
      const w = it.width ?? 0; // mm
      const l = it.length ?? 0; // mm
      const g = it.grammage ?? 0; // g/m2
      const q = it.quantity ?? 0;
      if (w > 0 && l > 0 && g > 0 && q > 0) {
        const areaM2 = (l / 1000) * (w / 1000);
        const weightKg = (areaM2 * g * q) / 1000; // g → kg
        return weightKg;
      }
    }
    return 0;
  };

  const familyPriceBy = (it: OrderItem): 'UNIT' | 'WEIGHT' => {
    const pb = String(it.inventoryItem?.commercialFamily?.priceBy || '').trim().toUpperCase();
    return pb === 'WEIGHT' || pb === 'PESO' ? 'WEIGHT' : 'UNIT';
  };

  const lineBase = (it: OrderItem): number => {
    const qty = it.quantity ?? 0;
    const price = it.unitPrice ?? 0;
    if (familyPriceBy(it) === 'WEIGHT') return computeWeightKg(it) * price;
    return qty * price;
  };

  const lineDiscount = (it: OrderItem): number => {
    const base = lineBase(it);
    const pct = Number(it.discountPct ?? 0);
    const dv = Number(it.discountValue ?? 0);
    const unitFactor = familyPriceBy(it) === 'WEIGHT' ? computeWeightKg(it) : (it.quantity ?? 0);
    return base * (pct / 100) + unitFactor * dv;
  };

  const saveHeader = async (partial: { paymentTerms?: string; deliveryDate?: string; customerName?: string; customerDoc?: string; triangularCustomerName?: string; triangularCustomerDoc?: string; clientId?: number | null; orderTypeId?: number | null }) => {
    if (!order) return;

    // Validate items: Sum of creases vs Width
    for (let i = 0; i < orderItems.length; i++) {
      const it = orderItems[i];
      const w = it.width || 0;
      if (w > 0) {
        const creases = it.creases || {};
        let sum = 0;
        for (let k = 1; k <= 8; k++) {
          sum += (Number(creases[k]) || 0);
        }
        
        if (sum > w) {
          alert(`A soma dos vincos está maior que a largura informada no item número ${i + 1}`);
          return;
        }
      }
    }

    try {
      const nextOrderTypeId =
        partial.orderTypeId !== undefined
          ? partial.orderTypeId
          : (order as any)?.orderTypeId != null
          ? Number((order as any).orderTypeId)
          : null;
      const prevOrderTypeId = (order as any)?.orderTypeId != null ? Number((order as any).orderTypeId) : null;
      const effectiveClientId = typeof partial.clientId === 'number' ? partial.clientId : hdrCustomerId;

      if (
        effectiveClientId &&
        nextOrderTypeId &&
        Number.isFinite(nextOrderTypeId) &&
        nextOrderTypeId > 0 &&
        nextOrderTypeId !== prevOrderTypeId &&
        orderItems.length > 0
      ) {
        const invIds = Array.from(
          new Set(
            orderItems
              .map((it) => Number((it as any)?.inventoryItemId ?? it?.inventoryItem?.id))
              .filter((n) => Number.isFinite(n) && n > 0)
          )
        );

        if (invIds.length > 0) {
          const params = new URLSearchParams();
          params.set('clientId', String(effectiveClientId));
          params.set('orderTypeId', String(Math.trunc(nextOrderTypeId)));
          params.set('ids', invIds.join(','));
          const allowedRes = await fetch(`/api/items?${params.toString()}`, { cache: 'no-store' });
          const allowedArr = await allowedRes.json().catch(() => []);
          const allowedById = new Map<number, any>();
          for (const it of Array.isArray(allowedArr) ? allowedArr : []) {
            const invId = Number((it as any)?.id);
            if (!Number.isFinite(invId) || invId <= 0) continue;
            allowedById.set(invId, it);
          }

          const toRemove = orderItems.filter((it) => {
            const invId = Number((it as any)?.inventoryItemId ?? it?.inventoryItem?.id);
            return Number.isFinite(invId) && invId > 0 && !allowedById.has(invId);
          });

          if (toRemove.length > 0) {
            const sample = toRemove
              .slice(0, 8)
              .map((it) => String(it?.sku || it?.inventoryItem?.sku || it?.name || 'Item'))
              .join(', ');
            const msg =
              `Ao alterar o Tipo de pedido, ${toRemove.length} item(ns) não ficarão disponíveis e serão removidos do pedido.\n\n` +
              `Ex.: ${sample}${toRemove.length > 8 ? '...' : ''}\n\n` +
              `Deseja continuar?`;
            if (!confirm(msg)) return;

            for (const it of toRemove) {
              const itemId = Number(it.id);
              if (!Number.isFinite(itemId) || itemId <= 0) continue;
              await fetch(`/api/sales/orders/items/${encodeURIComponent(String(itemId))}`, { method: 'DELETE' }).catch(() => {});
            }
          }

          const toReprice = orderItems.filter((it) => {
            const itemId = Number(it.id);
            const invId = Number((it as any)?.inventoryItemId ?? it?.inventoryItem?.id);
            if (!Number.isFinite(itemId) || itemId <= 0 || !Number.isFinite(invId) || invId <= 0) return false;
            if (toRemove.some((x) => Number(x.id) === itemId)) return false;
            const allowed = allowedById.get(invId);
            if (!allowed || typeof allowed !== 'object') return false;
            const nextUnitPrice = Number((allowed as any)?.unitPrice ?? it.unitPrice ?? 0);
            return Number.isFinite(nextUnitPrice) && Number(nextUnitPrice) !== Number(it.unitPrice ?? 0);
          });

          for (const it of toReprice) {
            const itemId = Number(it.id);
            if (!Number.isFinite(itemId) || itemId <= 0) continue;
            const invId = Number((it as any)?.inventoryItemId ?? it?.inventoryItem?.id);
            const allowed = allowedById.get(invId);
            await fetch(`/api/sales/orders/items/${encodeURIComponent(String(itemId))}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ unitPrice: Number((allowed as any)?.unitPrice ?? it.unitPrice ?? 0) }),
            }).catch(() => {});
          }

        }
      }

      const res = await fetch(`/api/sales/orders/${order.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(partial) });
      if (!res.ok) throw new Error('Falha ao salvar cabeçalho');
      const updated: SalesOrder = await res.json();
      setHdrCustomerId((updated as any)?.clientId != null ? Number((updated as any).clientId) : hdrCustomerId);
      setHdrDraft({
        paymentTerms: updated.paymentTerms || '',
        deliveryDate: updated.deliveryDate ? new Date(updated.deliveryDate).toISOString().slice(0,10) : '',
        customerName: updated.customerName || '',
        customerDoc: updated.customerDoc || '',
        orderTypeId: (updated as any)?.orderTypeId != null ? Number((updated as any).orderTypeId) : null,
        triangularCustomerName: updated.triangularCustomerName || '',
        triangularCustomerDoc: updated.triangularCustomerDoc || ''
      });
      await refreshOrder();
      setIsHeaderEditing(false);
    } catch (e: any) { alert(e?.message || String(e)); }
  };

  const refreshOrder = async () => {
    const oid = order?.id ?? numericId;
    if (!oid) return;
    const r = await fetch(`/api/sales/orders/${oid}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('Falha ao atualizar o pedido.');
    const data = await r.json();
    let nextItems: OrderItem[] = (data.items || []).map((it: any) => ({
      ...it,
      discountPct: Number(it?.discountPct ?? 0) || 0,
      discountValue: Number(it?.discountValue ?? 0) || 0,
    }));
    const clientIdForPricing = (data as any)?.clientId != null ? Number((data as any).clientId) : null;
    const orderTypeIdForPricing = (data as any)?.orderTypeId != null ? Number((data as any).orderTypeId) : null;
    if (
      clientIdForPricing &&
      Number.isFinite(clientIdForPricing) &&
      clientIdForPricing > 0 &&
      orderTypeIdForPricing &&
      Number.isFinite(orderTypeIdForPricing) &&
      orderTypeIdForPricing > 0 &&
      nextItems.length > 0
    ) {
      try {
        const invIds = Array.from(
          new Set(
            nextItems
              .map((it: any) => Number(it?.inventoryItemId ?? it?.inventoryItem?.id))
              .filter((n: any) => Number.isFinite(n) && n > 0)
          )
        );
        if (invIds.length > 0) {
          const params = new URLSearchParams();
          params.set('clientId', String(Math.trunc(clientIdForPricing)));
          params.set('orderTypeId', String(Math.trunc(orderTypeIdForPricing)));
          params.set('ids', invIds.join(','));
          const pRes = await fetch(`/api/items?${params.toString()}`, { cache: 'no-store' });
          if (pRes.ok) {
            const pArr = await pRes.json().catch(() => []);
            const map = new Map<number, any>();
            for (const it of Array.isArray(pArr) ? pArr : []) {
              const id = Number((it as any)?.id);
              if (!Number.isFinite(id) || id <= 0) continue;
              map.set(id, it);
            }
            nextItems = nextItems.map((it: any) => {
              const invId = Number(it?.inventoryItemId ?? it?.inventoryItem?.id);
              if (!Number.isFinite(invId) || invId <= 0) return it;
              const allowed = map.get(invId);
              if (!allowed) return it;
              const mergedInv: InventoryItem | null = ({ ...(it.inventoryItem || {}), ...(allowed as any) } as InventoryItem);
              const nextUnitPrice =
                !Number.isFinite(Number(it.unitPrice)) || Number(it.unitPrice) === 0
                  ? Number((allowed as any)?.unitPrice ?? it.unitPrice ?? 0)
                  : it.unitPrice;
              return { ...it, unitPrice: nextUnitPrice, inventoryItem: mergedInv };
            });
          }
        }
      } catch {
      }
    }
    setOrder(data);
    setOrderItems(current => nextItems.map(item =>
      pendingItemChanges.current.has(item.id) ? current.find(row => row.id === item.id) ?? item : item,
    ));
  };

  const previewItemChange = (updated: OrderItem) => {
    pendingItemChanges.current.set(updated.id, updated);
    setHasPendingItemChanges(true);
    setOrderItems(items => items.map(item => item.id === updated.id ? updated : item));
  };

  const updateBonusItems = async (url: string, method: 'POST' | 'PATCH' | 'DELETE', data?: object) => {
    if (!canEditBonusItems || savingBonusRef.current) return;
    savingBonusRef.current = true;
    setSavingBonusItems(true);
    setBonusEditError('');
    try {
      const response = await fetch(url, {
        method,
        ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error || 'Falha ao alterar os itens bonificados.');
      }
      await refreshOrder();
      return true;
    } catch (error) {
      setBonusEditError(error instanceof Error ? error.message : 'Falha ao alterar os itens bonificados.');
    } finally {
      savingBonusRef.current = false;
      setSavingBonusItems(false);
    }
  };

  const changeSavedBonusItem = async (operation: 'add' | 'set' | 'remove', id: number, quantity?: number) => {
    if (!order) return;
    if (storedBonus) {
      const saved = await updateBonusItems(`/api/sales/orders/${order.id}/campaign-bonus`, 'PATCH', {
        operation, inventoryItemId: id, quantity,
      });
      if (saved && operation === 'add') setAddingBonusItems(false);
    } else if (linkedBonus) {
      if (operation === 'add') {
        const saved = await updateBonusItems('/api/sales/orders/items', 'POST', {
          orderId: linkedBonus.id, inventoryItemId: id, quantity,
        });
        if (saved) setAddingBonusItems(false);
      } else {
        await updateBonusItems(`/api/sales/orders/items/${id}`, operation === 'remove' ? 'DELETE' : 'PATCH',
          operation === 'set' ? { quantity } : undefined);
      }
    }
  };

  const saveOrderItem = (updated: OrderItem) => {
    const pending = pendingItemChanges.current.get(updated.id);
    const save = itemSaveQueue.current.then(async () => {
      try {
        const response = await fetch(`/api/sales/orders/items/${updated.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(campaignSale ? { quantity: updated.quantity } : updated),
        });
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw new Error(data?.error || 'Falha ao salvar item.');
        }
      } catch (error) {
        alert(error instanceof Error ? error.message : 'Falha ao salvar item.');
      } finally {
        if (pendingItemChanges.current.get(updated.id) === pending) pendingItemChanges.current.delete(updated.id);
      }
      try {
        await refreshOrder();
      } catch (error) {
        alert(error instanceof Error ? error.message : 'Falha ao atualizar o pedido.');
      } finally {
        setHasPendingItemChanges(pendingItemChanges.current.size > 0);
      }
    });
    itemSaveQueue.current = save;
    return save;
  };

  const globalItems = orderItems;
  const globalSubtotal = globalItems.reduce((s, it) => s + lineBase(it), 0);
  const globalDiscount = globalItems.reduce((s, it) => s + lineDiscount(it), 0);
  const globalTotalNoTax = hasCampaignUse && order ? order.total : globalSubtotal - globalDiscount;
  const globalWeight = globalItems.reduce((s, it) => s + Math.round(computeWeightKg(it)), 0);

  const groups = useMemo(() => {
    const out = new Map<string, OrderItem[]>();
    for (const it of orderItems) {
      const key = familyName(it);
      const arr = out.get(key) || [];
      arr.push(it);
      out.set(key, arr);
    }
    return Array.from(out.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [orderItems]);

  // Removed startEdit, cancelEdit, saveEdit


  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-xl font-semibold">Manutenção de Pedidos</h1>
          {order && (
            <span className={`hidden sm:inline-flex text-xs px-2 py-1 rounded ${statusChipStyle(statusLabelPt(order.status))}`}>
              {statusLabelPt(order.status)}
            </span>
          )}
        </div>
        <div className="flex gap-2">
          <Link href="/sales/orders/new" className="px-3 py-2 border rounded bg-white hover:bg-gray-50" title="Novo Pedido" aria-label="Novo Pedido">
            <span className="inline-flex items-center gap-2">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M11 11V4h2v7h7v2h-7v7h-2v-7H4v-2h7Z"/></svg>
              Novo Pedido
            </span>
          </Link>
          <button className="px-3 py-2 border rounded" title="Voltar" aria-label="Voltar" onClick={() => router.back()}>
            <span className="inline-flex items-center gap-2">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2Z"/></svg>
              Voltar
            </span>
          </button>
        </div>
      </div>

      {loading && <div className="text-sm text-gray-600">Carregando…</div>}
      {error && <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">{error}</div>}

      {order && (
        <div className="space-y-3">
          {/* Header do pedido com ícones à direita */}
          <div className="border rounded bg-white p-2 text-sm overflow-x-hidden relative">
            <div className="flex flex-col sm:flex-row sm:items-start gap-3 min-w-0">
              <div className="order-1 sm:order-2 w-full sm:w-auto sm:ml-auto">
                <div className="flex flex-col items-stretch sm:items-end gap-2">
                  <div className="flex sm:justify-end">
                    <button 
                      className="flex items-center gap-1 px-3 py-1 text-sm bg-white border border-gray-300 rounded shadow-sm text-gray-700 opacity-50 cursor-not-allowed"
                      onClick={handleSimulateTaxes}
                      disabled
                    >
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
                      {simulating ? 'Simulando...' : 'Simular Impostos'}
                    </button>
                  </div>

                  <div className="flex items-center gap-2 sm:justify-end">
                    <button
                      className={`${ICON_BTN} ${generatingPdf || isHeaderEditing ? 'opacity-50 cursor-not-allowed' : ''}`}
                      title="Espelho do pedido (PDF)"
                      aria-label="Espelho do pedido (PDF)"
                      disabled={generatingPdf || isHeaderEditing}
                      style={{ opacity: generatingPdf || isHeaderEditing ? 0.5 : 1, pointerEvents: generatingPdf || isHeaderEditing ? 'none' : 'auto' }}
                      onClick={handleMirrorPdf}
                    >
                      {generatingPdf ? (
                        <svg className="animate-spin h-4 w-4 text-gray-700" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                        </svg>
                      ) : (
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                          <path d="M14 2v6h6"></path>
                          <path d="M16 13H8"></path>
                          <path d="M16 17H8"></path>
                          <path d="M10 9H8"></path>
                        </svg>
                      )}
                    </button>
                    <button className={`${ICON_BTN} ${integrating || !canSendToErp || isHeaderEditing ? 'opacity-50 cursor-not-allowed' : ''}`} title={sendsWithSale ? 'Envie o pedido de venda vinculado' : 'Enviar para ERP'} aria-label="Enviar para ERP" disabled={integrating || !canSendToErp || isHeaderEditing} onClick={async () => {
                  if (!order) return;
                  if (!confirm('Confirma enviar este pedido para o ERP?')) return;
                  setIntegrating(true);
                  try {
                    const res = await fetch(`/api/sales/orders/${order.id}/integrate`, {
                      method: 'POST', headers: { 'Content-Type': 'application/json' }
                    });
                    if (!res.ok) {
                        const err = await res.json().catch(() => ({} as any));
                        const msgs = extractErpMessages(err);
                        openErpModal(err?.error ? `Erro ao enviar para ERP: ${String(err.error)}` : 'Erro ao enviar para ERP', msgs.length ? msgs : ['Verifique o histórico de situação.']);
                        return;
                    }
                    const data = await res.json();
                    
                    if (data.newStatus === 'Erro na integração') {
                        const msgs = extractErpMessages(data);
                        openErpModal('Erros na integração', msgs.length ? msgs : ['Verifique o histórico de situação.']);
                    } else if (data.newStatus === 'Integrado') {
                        const msgs = extractErpMessages(data);
                        openErpModal('Pedido integrado com sucesso', msgs.length ? msgs : ['Envio realizado com sucesso.']);
                    } else {
                        const msgs = extractErpMessages(data);
                        openErpModal('Envio realizado', msgs.length ? msgs : ['Envio realizado. Verifique o status atual.']);
                    }

                    await refreshOrder();
                  } catch (e: any) { 
                      openErpModal('Erro ao enviar para ERP', [String(e?.message || e)]); 
                  } finally {
                      setIntegrating(false);
                  }
                }}>
                  {integrating ? (
                      <svg className="animate-spin h-4 w-4 text-gray-700" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                      </svg>
                  ) : (
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
                  )}
                </button>
                    <button className={`${ICON_BTN} ${!isDeletableStatus(order?.status) || isHeaderEditing ? 'opacity-50 cursor-not-allowed' : ''}`} title="Excluir" aria-label="Excluir" disabled={!isDeletableStatus(order?.status) || isHeaderEditing} style={{ opacity: !isDeletableStatus(order?.status) || isHeaderEditing ? 0.5 : 1, pointerEvents: !isDeletableStatus(order?.status) || isHeaderEditing ? 'none' : 'auto' }} onClick={async () => { if (!order) return; if (!confirm('Confirma excluir este pedido?')) return; const r = await fetch(`/api/sales/orders/${order.id}`, { method: 'DELETE' }); if (r.ok) router.push('/sales/orders'); else alert((await r.json().catch(() => null))?.error || 'Falha ao excluir pedido'); }}>
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                    </button>

                    <button
                      className={`${ICON_BTN} ${isHeaderEditing ? 'opacity-50 cursor-not-allowed' : ''}`}
                      title="Copiar Pedido"
                      aria-label="Copiar Pedido"
                      disabled={isHeaderEditing}
                      style={{ opacity: isHeaderEditing ? 0.5 : 1, pointerEvents: isHeaderEditing ? 'none' : 'auto' }}
                      onClick={() => {
                        if (!order) return;
                        router.push(`/sales/orders/new?copyFrom=${order.id}`);
                      }}
                    >
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                      </svg>
                    </button>

                    {isHeaderEditing ? (
                      <>
                        <button className="inline-flex items-center justify-center w-8 h-8 bg-white border border-gray-300 rounded shadow-sm hover:bg-gray-50 text-green-600" title="Salvar" aria-label="Salvar" disabled={hasPendingItemChanges || savingBonusItems} onClick={() => {
                      if (savingBonusRef.current) return;
                      const digits = deliveryDateBr.replace(/\D/g, '');
                      if (digits.length !== 0 && digits.length !== 8) {
                        alert('Entrega inválida. Use DD/MM/AAAA.');
                        return;
                      }
                      const deliveryDate = digits.length === 8 ? brToIsoDate(deliveryDateBr) : '';
                      if (deliveryDate === null) {
                        alert('Entrega inválida. Use DD/MM/AAAA.');
                        return;
                      }
                      saveHeader({
                        deliveryDate,
                        triangularCustomerName: hdrDraft.triangularCustomerName,
                        triangularCustomerDoc: hdrDraft.triangularCustomerDoc,
                        ...(!hasCampaignUse ? {
                          paymentTerms: hdrDraft.paymentTerms,
                          customerName: hdrDraft.customerName,
                          customerDoc: hdrDraft.customerDoc,
                          orderTypeId: linkedOrderTypes.length > 0 ? (hdrDraft.orderTypeId ?? null) : undefined,
                          clientId: hdrCustomerId,
                        } : {}),
                      });
                    }}>
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z"/></svg>
                    </button>
                    <button className="inline-flex items-center justify-center w-8 h-8 bg-red-50 border border-red-200 rounded shadow-sm hover:bg-red-100 text-red-600" title="Cancelar" aria-label="Cancelar" disabled={savingBonusItems} onClick={() => { setIsHeaderEditing(false); setHdrCustomerId((order as any)?.clientId != null ? Number((order as any).clientId) : hdrCustomerId); setHdrDraft({ paymentTerms: order.paymentTerms || '', deliveryDate: order.deliveryDate ? new Date(order.deliveryDate).toISOString().slice(0,10) : '', customerName: order.customerName || '', customerDoc: order.customerDoc || '', orderTypeId: (order as any)?.orderTypeId != null ? Number((order as any).orderTypeId) : null, triangularCustomerName: order.triangularCustomerName || '', triangularCustomerDoc: order.triangularCustomerDoc || '' }); }}>
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M18.3 5.71 12 12l6.3 6.29-1.41 1.42L10.59 13.41 4.29 19.71 2.88 18.3 9.17 12 2.88 5.71 4.29 4.29 10.59 10.59 16.89 4.29l1.41 1.42Z"/></svg>
                    </button>
                      </>
                    ) : (
                      <button 
                        className={`${ICON_BTN} ${editButtonDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
                        title="Editar"
                        aria-label="Editar" 
                        disabled={editButtonDisabled}
                        onClick={async () => {
                        const status = statusLabelPt(order?.status);
                        if (status === 'Integrado') {
                            setCheckingEdit(true);
                            try {
                                const res = await fetch(`/api/sales/orders/${order!.id}/integrate`, {
                                    method: 'POST', 
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ resource: 'checkPedidoExiste' })
                                });
                                if (!res.ok) {
                                    const err = await res.json();
                                    throw new Error(err.error || 'Falha na verificação');
                                }
                                const data = await res.json();
                                
                                let errorSubType = null;
                                let errorDescription = null;
                                
                                const findError = (obj: any) => {
                                    if (obj && typeof obj === 'object') {
                                        if (obj.ErrorSubType) return { type: obj.ErrorSubType, desc: obj.ErrorDescription };
                                    }
                                    return null;
                                };
                                
                                if (Array.isArray(data)) {
                                    for (const item of data) {
                                        const found = findError(item);
                                        if (found) { errorSubType = found.type; errorDescription = found.desc; break; }
                                    }
                                } else {
                                    const found = findError(data);
                                    if (found) { 
                                        errorSubType = found.type; errorDescription = found.desc; 
                                    } else if (data.RowErrors && Array.isArray(data.RowErrors)) {
                                        for (const item of data.RowErrors) {
                                            const f = findError(item);
                                            if (f) { errorSubType = f.type; errorDescription = f.desc; break; }
                                        }
                                    }
                                }
                                
                                if (errorSubType === 'INFORMATION') {
                                    const patchRes = await fetch(`/api/sales/orders/${order!.id}`, {
                                        method: 'PATCH',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify({ status: 'Orçamento' })
                                    });
                                    if (!patchRes.ok) throw new Error('Falha ao reverter status para Orçamento');
                                    await refreshOrder();
                                    setIsHeaderEditing(true);
                                } else {
                                    alert(errorDescription || 'Erro: Não foi possível verificar a edição do pedido (ErrorSubType inválido ou ausente).');
                                }
                            } catch (e: any) {
                                alert(e.message || String(e));
                            } finally {
                                setCheckingEdit(false);
                            }
                        } else {
                            setIsHeaderEditing(true);
                        }
                    }}
                  >
                    {checkingEdit ? (
                        <svg className="animate-spin h-4 w-4 text-gray-700" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                        </svg>
                    ) : (
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path></svg>
                    )}
                  </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2 sm:justify-end">
                    <button
                      type="button"
                      className={`inline-flex items-center gap-2 h-8 px-3 border rounded bg-white hover:bg-gray-50 text-gray-700 text-sm whitespace-nowrap ${
                        isHeaderEditing ? 'opacity-50 cursor-not-allowed' : ''
                      }`}
                      disabled={isHeaderEditing}
                      onClick={() => {
                        setNotesDraft(String(order.notes || '').slice(0, 255));
                        setNotesOpen(true);
                      }}
                    >
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15a4 4 0 0 1-4 4H7l-4 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z" />
                        <path d="M7 8h10" />
                        <path d="M7 12h7" />
                      </svg>
                      Observação
                    </button>

                    <button
                      type="button"
                      className="inline-flex items-center justify-center w-8 h-8 border rounded bg-white hover:bg-gray-50 text-gray-700"
                      title={headerCollapsed ? 'Exibir campos' : 'Ocultar campos'}
                      aria-label={headerCollapsed ? 'Exibir campos' : 'Ocultar campos'}
                      onClick={() => {
                        headerCollapsedTouchedRef.current = true;
                        setHeaderCollapsed((v) => !v);
                      }}
                    >
                      {headerCollapsed ? (
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                          <path d="M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41Z" />
                        </svg>
                      ) : (
                        <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
                          <path d="M7.41 15.41 12 10.83l4.59 4.58L18 14l-6-6-6 6 1.41 1.41Z" />
                        </svg>
                      )}
                    </button>
                  </div>
                </div>
                <div className="mt-2 sm:hidden">
                  <span className={`inline-flex text-xs px-2 py-1 rounded ${statusChipStyle(statusLabelPt(order.status))}`}>
                    {statusLabelPt(order.status)}
                  </span>
                </div>
              </div>

              <div className="order-2 sm:order-1 flex flex-col gap-3 flex-1 min-w-0">
                {/* Linha Superior: Número, Data, Entidade, Última Simulação */}
                <div className="flex flex-wrap items-center gap-8">
                  <div>
                    <span className="text-gray-600">Número</span>
                    <div className="font-mono mt-1">{order.code}</div>
                  </div>
                  <div>
                    <span className="text-gray-600">Pedido ERP</span>
                    <div className="font-mono mt-1 text-blue-600">{order.erpOrderNumber || '-'}</div>
                  </div>
                  <div>
                    <span className="text-gray-600">Data</span>
                    <div className="mt-1">{new Date(order.orderDate).toLocaleDateString('pt-BR')}</div>
                  </div>
                  {order.entity && (
                    <div>
                      <span className="text-gray-600">Entidade</span>
                      <div className="mt-1 font-medium">{order.entity.name}</div>
                    </div>
                  )}
                  {order.lastTaxSimulation && (
                     <div className="ml-auto">
                       <span className="text-gray-600">Última simulação</span>
                       <div className="mt-1">
                         {new Date(order.lastTaxSimulation).toLocaleDateString('pt-BR')} - {new Date(order.lastTaxSimulation).toLocaleTimeString('pt-BR')}
                       </div>
                     </div>
                  )}
                </div>

                {/* Linha de Inputs: Cliente, Tipo */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 mt-2 min-w-0">
                  <div className={`md:col-span-6 ${!canEditCommercialHeader || (order.items && order.items.length > 0) || !['OPEN', 'Orçamento'].includes(order.status || '') ? "opacity-75 pointer-events-none" : ""}`} inert={hasCampaignUse || undefined}>
                     <AsyncSelect
                        label="Cliente"
                        value={hdrDraft.customerName ?? ''}
                        onChange={(val) => setHdrDraft((d) => ({ ...d, customerName: val }))}
                        onSelectObj={(item) => {
                           const cid = Number(item.id);
                           setHdrDraft((d) => ({ ...d, customerName: item.name, customerDoc: item.doc, orderTypeId: null, paymentTerms: '' }));
                           setHdrCustomerId(Number.isFinite(cid) && cid > 0 ? cid : null);
                           if (Number.isFinite(cid) && cid > 0) loadPaymentTermsForClient(cid);
                        }}
                        fetchUrl={(q) => `/api/base/clients?q=${q}`}
                        placeholder="Pesquise por nome ou documento"
                        getLabel={(item) => item.name}
                        renderOption={(item) => (
                          <div>
                            <div className="font-medium">{item.name}</div>
                            <div className="text-xs text-gray-500">{item.doc}</div>
                          </div>
                        )}
                      />
                  </div>
                  <div className={`md:col-span-6 ${!isHeaderEditing ? "opacity-75 pointer-events-none" : ""}`}>
                    <span className="text-gray-600">Tipo de pedido</span>
                    <select
                      className="mt-1 w-full px-2 py-1 border rounded"
                      value={hdrDraft.orderTypeId != null ? String(hdrDraft.orderTypeId) : ''}
                      onChange={(e) => {
                        const v = e.target.value;
                        setHdrDraft((d) => ({ ...d, orderTypeId: v ? Number(v) : null }));
                      }}
                      disabled={!canEditCommercialHeader || !hdrCustomerId || linkedOrderTypesLoading || linkedOrderTypes.length === 0}
                    >
                      <option value="">
                        {!hdrCustomerId
                          ? 'Selecione um cliente'
                          : linkedOrderTypesLoading
                          ? 'Carregando...'
                          : linkedOrderTypes.length === 0
                          ? 'Nenhum tipo vinculado'
                          : 'Selecione...'}
                      </option>
                      {linkedOrderTypes
                        .slice()
                        .sort((a, b) => String(a.descricao || '').localeCompare(String(b.descricao || ''), 'pt-BR'))
                        .map((ot) => (
                          <option key={ot.id} value={String(ot.id)}>
                            {ot.codtipoped} - {ot.descricao}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>

                {!headerCollapsed && (
                <>
                {/* Linha de Inputs: Pagamento, Entrega, Triangular */}
                <div className="grid grid-cols-1 md:grid-cols-12 gap-3 mt-2 min-w-0">
                  <div className={`md:col-span-6 ${!isHeaderEditing ? "opacity-75 pointer-events-none" : ""}`}>
                    <span className="text-gray-600">Condição de pagamento</span>
                    <select
                      className="mt-1 w-full px-2 py-1 border rounded"
                      value={hdrDraft.paymentTerms ?? ''}
                      onChange={(e) => setHdrDraft((d) => ({ ...d, paymentTerms: e.target.value }))}
                      disabled={isFreePaymentTermsOrderType || !canEditCommercialHeader || !hdrCustomerId || paymentTermsLoading || paymentTermsOptions.length === 0}
                    >
                      <option value="">
                        {isFreePaymentTermsOrderType
                          ? 'Não se aplica'
                          : !hdrCustomerId
                          ? 'Selecione um cliente'
                          : paymentTermsLoading
                          ? 'Carregando...'
                          : paymentTermsOptions.length === 0
                          ? 'Nenhuma condição vinculada'
                          : 'Selecione...'}
                      </option>
                      {paymentTermsOptions.map((pt) => {
                        const label = paymentTermLabel(pt);
                        if (!label) return null;
                        return (
                          <option key={String(pt?.code ?? label)} value={label}>
                            {label}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div className="md:col-span-6 min-w-0">
                    <span className="text-gray-600">Entrega</span>
                    <input type="text" inputMode="numeric" placeholder="DD/MM/AAAA" className="mt-1 block w-full min-w-0 max-w-full px-2 py-1 border rounded sm:hidden" value={deliveryDateBr} onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, '').slice(0, 8);
                      let next = digits;
                      if (digits.length > 2) next = `${digits.slice(0, 2)}/${digits.slice(2)}`;
                      if (digits.length > 4) next = `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
                      setDeliveryDateBr(next);
                      if (digits.length === 0) {
                        setHdrDraft((d) => ({ ...d, deliveryDate: '' }));
                        return;
                      }
                      if (digits.length !== 8) {
                        setHdrDraft((d) => ({ ...d, deliveryDate: '' }));
                        return;
                      }
                      const iso = brToIsoDate(next);
                      setHdrDraft((d) => ({ ...d, deliveryDate: iso ?? '' }));
                    }} disabled={!isHeaderEditing} />
                    <input type="date" className="mt-1 hidden sm:block w-full min-w-0 max-w-full px-2 py-1 border rounded" value={hdrDraft.deliveryDate ?? ''} onChange={(e) => setHdrDraft((d) => ({ ...d, deliveryDate: e.target.value }))} disabled={!isHeaderEditing} />
                  </div>
                </div>

                {/* Totais */}
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3 mt-2">
                  <div>
                    <span className="text-gray-600">Total Sem Imp R$</span>
                    <div className="mt-1 w-full px-2 py-1 border rounded bg-gray-50 text-gray-800">{fmtCurrency(globalTotalNoTax)}</div>
                  </div>
                  <div>
                    <span className="text-gray-600">Total Com Imp R$</span>
                    <div className="mt-1 w-full px-2 py-1 border rounded bg-yellow-100 text-gray-800 font-bold">{fmtCurrency(order.totalWithTax ?? 0)}</div>
                  </div>
                  <div>
                    <span className="text-gray-600">Total Peso (KG)</span>
                    <div className="mt-1 w-full px-2 py-1 border rounded bg-gray-50 text-gray-800">{fmtInt(globalWeight)}</div>
                  </div>
                  <div>
                    <span className="text-gray-600">Total Fat. R$</span>
                    <div className="mt-1 w-full px-2 py-1 border rounded bg-blue-50 text-gray-800 font-medium" title="Atualizado via ERP">{fmtCurrency(order.totalInvoiced ?? 0)}</div>
                  </div>
                </div>
                </>
                )}
              </div>
            </div>
          </div>

          {/* Histórico de situação */}
          <div className="border rounded bg-white">
            <div className="px-3 py-2 border-b flex items-center gap-2">
              <span className="text-sm text-gray-700">Histórico de situação</span>
              <button
                className={ICON_BTN}
                title={showHistory ? 'Ocultar histórico' : 'Mostrar histórico'}
                aria-label={showHistory ? 'Ocultar histórico' : 'Mostrar histórico'}
                onClick={() => setShowHistory((v) => !v)}
              >
                {showHistory ? (
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7 14l5-5 5 5H7z"/></svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7 10l5 5 5-5H7z"/></svg>
                )}
              </button>
              <button className="ml-auto px-2 py-1 text-xs border rounded bg-white hover:bg-gray-100" onClick={refreshOrder}>Atualizar</button>
            </div>
            {showHistory && (
              <div className="p-3 space-y-3">
                {(order as any)?.statusHistory?.map((h: any) => (
                  <div key={h.id} className="border rounded p-2">
                    <div className="flex items-center gap-2">
                      <span className={`text-xs px-2 py-1 rounded ${statusChipStyle(statusLabelPt(h.status))}`}>{statusLabelPt(h.status)}</span>
                      <span className="text-xs text-gray-600">{new Date(h.changedAt).toLocaleString('pt-BR')}</span>
                    </div>
                    <div className="mt-2 text-sm text-gray-800 space-y-1">
                      {(h.messages || []).map((m: any, idx: number) => (
                        <div key={idx}>{translateHistoryMessageLabel(String(m))}</div>
                      ))}
                    </div>
                  </div>
                ))}
                {!(order as any)?.statusHistory?.length && (
                  <div className="text-xs text-gray-500">Sem registros de histórico.</div>
                )}
              </div>
            )}
          </div>

          {/* Histórico de Faturamento */}
          <div className="border rounded bg-white">
            <div className="px-3 py-2 border-b flex items-center gap-2">
              <span className="text-sm text-gray-700">Histórico de Faturamento</span>
              <button
                className={ICON_BTN}
                title={showBilling ? 'Ocultar faturamento' : 'Mostrar faturamento'}
                aria-label={showBilling ? 'Ocultar faturamento' : 'Mostrar faturamento'}
                onClick={() => {
                  const next = !showBilling;
                  setShowBilling(next);
                  if (next) loadInvoices();
                }}
              >
                {showBilling ? (
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7 14l5-5 5 5H7z"/></svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7 10l5 5 5-5H7z"/></svg>
                )}
              </button>
            </div>
            {showBilling && (
              <>
                <div className="sm:hidden divide-y">
                  {loadingInvoices && <div className="px-3 py-4 text-center text-gray-500 text-sm">Carregando...</div>}
                  {!loadingInvoices && invoices.length === 0 && <div className="px-3 py-4 text-center text-gray-500 text-sm">Nenhum faturamento registrado.</div>}
                  {!loadingInvoices && invoices.map((inv) => (
                    <div key={inv.id} className="p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-gray-900 truncate">{inv.invoiceNumber}</div>
                          <div className="text-xs text-gray-600">{new Date(inv.issueDate).toLocaleDateString('pt-BR')}</div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-xs text-gray-600">{fmtNumber(inv.totalWeight)} Kg</div>
                          <div className="text-sm font-medium text-gray-900">{fmtCurrency(inv.totalValue)}</div>
                        </div>
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        {inv.danfeFileName && (
                          <a 
                            href={`/api/sales/orders/${order?.id ?? numericId}/invoices/${inv.id}/download?type=danfe`} 
                            target="_blank" 
                            className="px-2 py-1 text-xs border rounded bg-white hover:bg-gray-100 text-blue-600"
                          >
                            Baixar DANFE
                          </a>
                        )}
                        {inv.xmlFileName && (
                          <a 
                            href={`/api/sales/orders/${order?.id ?? numericId}/invoices/${inv.id}/download?type=xml`} 
                            target="_blank" 
                            className="px-2 py-1 text-xs border rounded bg-white hover:bg-gray-100 text-green-600"
                          >
                            Baixar XML
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hidden sm:block overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-3 py-2 text-left">Nr Nota Fiscal</th>
                        <th className="px-3 py-2 text-left">Data Emissão</th>
                        <th className="px-3 py-2 text-right">Vlr Tot Nota R$</th>
                        <th className="px-3 py-2 text-right">Peso Tot Nota Kg</th>
                        <th className="px-3 py-2 text-center">Opções</th>
                      </tr>
                    </thead>
                    <tbody>
                      {loadingInvoices && <tr><td colSpan={5} className="px-3 py-4 text-center text-gray-500">Carregando...</td></tr>}
                      {!loadingInvoices && invoices.length === 0 && <tr><td colSpan={5} className="px-3 py-4 text-center text-gray-500">Nenhum faturamento registrado.</td></tr>}
                      {!loadingInvoices && invoices.map((inv) => (
                        <tr key={inv.id} className="border-t hover:bg-gray-50">
                          <td className="px-3 py-2">{inv.invoiceNumber}</td>
                          <td className="px-3 py-2">{new Date(inv.issueDate).toLocaleDateString('pt-BR')}</td>
                          <td className="px-3 py-2 text-right">{fmtCurrency(inv.totalValue)}</td>
                          <td className="px-3 py-2 text-right">{fmtNumber(inv.totalWeight)}</td>
                          <td className="px-3 py-2 text-center">
                            <div className="flex justify-center gap-2">
                              {inv.danfeFileName && (
                                <a 
                                  href={`/api/sales/orders/${order?.id ?? numericId}/invoices/${inv.id}/download?type=danfe`} 
                                  target="_blank" 
                                  className="px-2 py-1 text-xs border rounded bg-white hover:bg-gray-100 text-blue-600"
                                >
                                  Baixar DANFE
                                </a>
                              )}
                              {inv.xmlFileName && (
                                <a 
                                  href={`/api/sales/orders/${order?.id ?? numericId}/invoices/${inv.id}/download?type=xml`} 
                                  target="_blank" 
                                  className="px-2 py-1 text-xs border rounded bg-white hover:bg-gray-100 text-green-600"
                                >
                                  Baixar XML
                                </a>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>

          <div className="border rounded bg-white">
            <div className="px-3 py-2 border-b flex items-center gap-2">
              <span className="text-sm text-gray-700">Campanhas</span>
            </div>
            <div className="px-3 py-3 text-sm text-gray-800">
              {order.campaignUse ? (
                <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900">
                  <div>Campanha: {order.campaignUse.campaignDescription} · Bônus disponível {fmtCurrency(order.campaignUse.availableCents / 100)}</div>
                  {hasBonusItems ? (
                    <div>
                      {fmtCurrency(order.campaignUse.usedCents / 100)} utilizados em itens bonificados
                      {linkedBonus && <> · <a className="underline" href={`/sales/orders/${linkedBonus.id}`}>{linkedBonus.code}</a></>}
                    </div>
                  ) : order.campaignUse.usedCents > 0
                    ? <div>Desconto aplicado ao pedido {fmtCurrency(order.campaignUse.usedCents / 100)}</div>
                    : <div>O pedido está sem desconto de campanha elegível.</div>}
                  {hasBonusItems && order.campaignUse.orderDiscountCents > 0 && (
                    <div>Saldo aplicado como desconto no pedido {fmtCurrency(order.campaignUse.orderDiscountCents / 100)}</div>
                  )}
                </div>
              ) : order.campaignOrigin ? (
                <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900">
                  {order.campaignOrigin.campaignDescription} · Bonificação do pedido{' '}
                  <a className="underline" href={`/sales/orders/${order.campaignOrigin.order.id}`}>{order.campaignOrigin.order.code}</a>
                </div>
              ) : order.promotionalCampaign ? (
                <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-900">
                  {order.promotionalCampaign.campaigns.length === 1 ? 'Campanha: ' : ''}
                  {order.promotionalCampaign.campaignDescription} - Valor Bônus {fmtCurrency(order.promotionalCampaign.bonusValue)}
                </div>
              ) : (
                <div className="text-gray-500">Nenhuma campanha elegível encontrada.</div>
              )}
              {hasBonusItems && order.campaignUse && (
                <div className="mt-2 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">Itens bonificados</span>
                    {savingBonusItems && <span role="status" className="text-xs text-gray-600">Salvando bonificação…</span>}
                    <button type="button" className="ml-auto rounded border px-2 py-1 text-xs hover:bg-gray-50 disabled:opacity-50"
                      disabled={!canEditBonusItems || !order.bonusPriceTable}
                      onClick={() => { setBonusEditError(''); setAddingBonusItems(true); }}>
                      Adicionar itens bonificados
                    </button>
                  </div>
                  {addingBonusItems && isHeaderEditing && canEditOrder && (
                    <div className="rounded border">
                      <OrderItemPicker<BonusCatalogItem> bonusOrderId={linkedBonus?.id}
                        campaignOrderId={storedBonus ? order.id : undefined}
                        onClose={() => setAddingBonusItems(false)}
                        onSelect={item => void changeSavedBonusItem('add', item.id, 1)} />
                    </div>
                  )}
                  {bonusEditError && <p role="alert" className="text-xs text-red-700">{bonusEditError}</p>}
                  <CampaignBonusItems items={bonusItems}
                    bonusValue={order.campaignUse.availableCents / 100}
                    discountValue={order.campaignUse.orderDiscountCents / 100}
                    editable={canEditBonusItems} quantityOnBlur
                    onQuantityChange={(item, quantity) => {
                      if (!item.id) return;
                      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 2147483647) {
                        setBonusEditError('Informe uma quantidade inteira positiva.');
                        return;
                      }
                      void changeSavedBonusItem('set', item.id, quantity);
                    }}
                    onRemove={item => {
                      if (item.id && confirm('Confirma excluir este item bonificado?')) {
                        void changeSavedBonusItem('remove', item.id);
                      }
                    }} />
                </div>
              )}
              {bonusExceeded && campaignUse && !hasBonusItems && (
                <p role="status" className="mt-2 text-sm text-red-700">
                  Os itens bonificados excedem o bônus disponível em {fmtCurrency((campaignUse.usedCents - campaignUse.availableCents) / 100)}.
                  Ajuste as quantidades no pedido de bonificação antes de enviar a venda ao ERP.
                </p>
              )}
            </div>
          </div>

          {/* Seção Itens + grupos por família */}
          <div className="border rounded bg-white">
            <div className="px-3 py-2 border-b flex items-center gap-2">
              <span className="text-sm text-gray-700">Itens</span>
              {hasPendingItemChanges && <span role="status" className="text-xs text-gray-600">Salvando itens…</span>}
              <label
                className={`ml-auto flex items-center gap-2 text-xs text-gray-700 ${!canEditItems || (isOrderTypeRequired && !hasSelectedOrderType) || isCpfCustomer || isSelfCustomer ? 'opacity-50' : ''}`}
              >
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={searchHistItemDiscount}
                  disabled={!canAddItems || (isOrderTypeRequired && !hasSelectedOrderType) || isCpfCustomer || isSelfCustomer}
                  onChange={(e) => setSearchHistItemDiscount(e.target.checked)}
                />
                Busca Hist Desconto Item
              </label>
              <button 
                className={`px-2 py-1 text-xs border rounded bg-white hover:bg-gray-100 ${!canAddItems || (isOrderTypeRequired && !hasSelectedOrderType) ? 'opacity-50 cursor-not-allowed' : ''}`}
                disabled={!canAddItems || (isOrderTypeRequired && !hasSelectedOrderType)}
                title={
                  isOrderTypeRequired && !hasSelectedOrderType
                    ? 'Selecione o tipo de pedido primeiro'
                    : !canAddItems
                    ? 'Pedido não pode ser alterado'
                    : ''
                }
                onClick={() => { 
                  if (!isHeaderEditing) setIsHeaderEditing(true);
                  if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 767px)').matches) {
                    setHeaderCollapsed(true);
                  }
                  setAddingItems(true);
                  setSearchTerm('');
                  searchClientItems('');
                }}
              >
                Adicionar itens
              </button>
            </div>
            {addingItems && (
              <div className="p-3 border-b">
                <div className="flex items-center gap-2">
                  <input className="flex-1 px-2 py-1 border rounded" placeholder="Pesquisar itens do cliente" value={searchTerm} onChange={(e) => { const v = e.target.value; setSearchTerm(v); searchClientItems(v); }} autoFocus />
                  <button className="px-2 py-1 text-xs border rounded" onClick={() => setAddingItems(false)}>Fechar</button>
                </div>
                <div className="mt-2">
                  {searchLoading && <div className="text-xs text-gray-500">Buscando…</div>}
                  {!searchLoading && searchResults.length === 0 && (
                    <div className="text-xs text-gray-500">
                      {isOrderTypeRequired && !hasSelectedOrderType
                        ? 'Selecione o tipo de pedido primeiro.'
                        : 'Nenhum item vinculado ao cliente encontrado.'}
                    </div>
                  )}
                  <ul className="divide-y max-h-60 overflow-auto">
                    {searchResults.map((it) => (
                      <li key={it.id} className="py-2 flex items-center gap-3 cursor-pointer hover:bg-gray-50 px-2 rounded" onClick={() => addItemToOrder(it)}>
                        <div className="w-10 h-10 border rounded bg-white overflow-hidden flex items-center justify-center shrink-0">
                          {it.sku ? (
                            <img
                              src={`/api/items/sku/${encodeURIComponent(String(it.sku))}/thumbnail`}
                              alt=""
                              className="w-10 h-10 object-contain"
                              loading="lazy"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                              }}
                            />
                          ) : null}
                        </div>
                        <div className="flex-1">
                          <div className="text-sm font-medium">{it.name}</div>
                          <div className="text-xs text-gray-600">{it.sku || '-'} • {it.unit || '-'}</div>
                        </div>
                        <button className="px-2 py-1 text-xs border rounded bg-white hover:bg-gray-100" onClick={(e) => { e.stopPropagation(); addItemToOrder(it); }}>Adicionar</button>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
          {groups.map(([fam, list]) => (
            <div key={fam} className="border rounded bg-white">
              <div className="sm:hidden divide-y">
                {list.map((it) => {
                  const hasCore = list.some(supportsCoreDims);
                  const isFeatures = showFeaturesFor === it.id;

                  return (
                    <SalesOrderItemCard
                      key={it.id}
                      item={it}
                      isOrderEditable={canEditOrder}
                      canDelete={canEditOrder && !hasPendingItemChanges}
                      disableDiscountFields={Boolean(campaignSale) || isCpfCustomer || isSelfCustomer}
                      onPreviewUpdate={previewItemChange}
                      onAutoSave={saveOrderItem}
                      onDelete={async () => {
                        if (!order) return;
                        if (!confirm("Confirma excluir este item?")) return;
                        try {
                          const r = await fetch(`/api/sales/orders/items/${it.id}`, { method: "DELETE" });
                          if (!r.ok) {
                            const err = await r.json().catch(() => ({}));
                            throw new Error(err.error || "Falha ao excluir item");
                          }
                          await refreshOrder();
                        } catch (e: any) { alert(e?.message || String(e)); }
                      }}
                      showFeatures={isFeatures}
                      toggleFeatures={() => setShowFeaturesFor(isFeatures ? null : it.id)}
                      computeWeightKg={computeWeightKg}
                      fmtInt={fmtInt}
                      hasCoreCol={hasCore}
                    />
                  );
                })}
              </div>
              <div className="hidden sm:block overflow-x-auto">
                <table className="min-w-full text-sm table-fixed">
                  <thead>
                    <tr className="bg-gray-50">
                      <th className="p-2 text-left w-[420px]">Item</th>
                      <th className="p-2 text-left w-24">SKU</th>
                      <th className="p-2 text-left w-16">UM</th>
                      <th className="p-2 text-left w-28">Tab. Preço</th>
                      {(() => { const hasCore = list.some(supportsCoreDims); return hasCore ? (<><th className="p-2 text-left w-24">Diâmetro</th><th className="p-2 text-left w-24">Tubete</th></>) : null; })()}
                      <th className="p-2 text-left w-20">Qtd</th>
                      <th className="p-2 text-left w-24">Peso (KG)</th>
                      <th className="p-2 text-left w-24">Preço</th>
                      <th className="p-2 text-left w-20">Desc (%)</th>
                      <th className="p-2 text-left w-24">Desc (R$)</th>
                      <th className="p-2 text-left w-24">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((it) => {
                      const hasCore = list.some(supportsCoreDims);
                      const isFeatures = showFeaturesFor === it.id;

                      return (
                        <SalesOrderItemRow
                           key={it.id}
                           item={it}
                           isOrderEditable={isHeaderEditing && canEditItems}
                           canDelete={canEditOrder && !hasPendingItemChanges && (hasCampaignUse || !isHeaderEditing)}
                           disableDiscountFields={Boolean(campaignSale) || isCpfCustomer || isSelfCustomer}
                           onPreviewUpdate={previewItemChange}
                           onAutoSave={saveOrderItem}
                           onDelete={async () => {
                               if (!confirm('Confirma excluir este item?')) return;
                               try {
                                 const res = await fetch(`/api/sales/orders/items/${it.id}`, { method: 'DELETE' });
                                 if (!res.ok) {
                                   const err = await res.json().catch(() => ({}));
                                   throw new Error(err.error || 'Falha ao excluir item');
                                 }
                                 await refreshOrder();
                               } catch (e: any) { alert(e?.message || String(e)); }
                           }}
                           showFeatures={isFeatures}
                           toggleFeatures={() => setShowFeaturesFor(isFeatures ? null : it.id)}
                           computeWeightKg={computeWeightKg}
                           fmtInt={fmtInt}
                           hasCoreCol={hasCore}
                        />
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {(() => {
                const subtotal = list.reduce((s, it) => s + lineBase(it), 0);
                const discountTotal = list.reduce((s, it) => s + lineDiscount(it), 0);
                const total = subtotal - discountTotal;
                const totalWeight = list.reduce((s, it) => s + Math.round(computeWeightKg(it)), 0);
                return (
                  <div className="px-3 py-2 text-xs text-gray-700 flex gap-6 justify-end border-t">
                    <span>Subtotal: {fmtCurrency(subtotal)}</span>
                    <span>Descontos: {fmtCurrency(discountTotal)}</span>
                    <span>Total Sem Imp R$: {fmtCurrency(total)}</span>
                    <span>Total Peso (KG): {fmtInt(totalWeight)}</span>
                    <span className="font-bold text-blue-700 bg-blue-50 px-2 rounded">Total Fat. R$: {fmtCurrency(order.totalInvoiced)}</span>
                  </div>
                );
              })()}
            </div>
          ))}
        </div>
      )}

      {notesOpen && order && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-lg bg-white rounded border shadow-lg">
            <div className="flex items-center justify-between px-4 py-3 border-b">
              <div className="font-medium">Observação do Pedido</div>
              <button
                type="button"
                className="px-2 py-1 rounded border hover:bg-gray-50"
                onClick={() => setNotesOpen(false)}
                aria-label="Fechar"
                title="Fechar"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
                  <path d="M18.3 5.71 12 12l6.3 6.29-1.41 1.42L10.59 13.41 4.29 19.71 2.88 18.3 9.17 12 2.88 5.71 4.29 4.29 10.59 10.59 16.89 4.29l1.41 1.42Z" />
                </svg>
              </button>
            </div>
            <div className="p-4 space-y-2">
              <div className="text-xs text-gray-600">Até 255 caracteres</div>
              <textarea
                className="w-full border rounded px-3 py-2 whitespace-pre-wrap"
                value={notesDraft}
                maxLength={255}
                onChange={(e) => setNotesDraft(e.target.value.slice(0, 255))}
                placeholder="Digite a observação do pedido"
                rows={5}
                wrap="soft"
              />
              <div className="flex items-center justify-between">
                <div className="text-xs text-gray-500">{notesDraft.length}/255</div>
                <div className="flex gap-2">
                  <button type="button" className="px-3 py-2 border rounded hover:bg-gray-50" onClick={() => setNotesOpen(false)} disabled={savingNotes}>
                    Cancelar
                  </button>
                  <button
                    type="button"
                    className={`px-3 py-2 rounded bg-blue-600 text-white hover:bg-blue-700 ${savingNotes ? 'opacity-50 cursor-not-allowed' : ''}`}
                    disabled={savingNotes}
                    onClick={async () => {
                      const next = String(notesDraft || '').trim().slice(0, 255);
                      setSavingNotes(true);
                      try {
                        const res = await fetch(`/api/sales/orders/${order.id}`, {
                          method: 'PATCH',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ notes: next || null }),
                        });
                        const data = await res.json().catch(() => ({} as any));
                        if (!res.ok) throw new Error(data?.error || `Erro ${res.status}`);
                        setOrder((prev) => (prev ? { ...prev, notes: (data as any)?.notes ?? (next || null) } : prev));
                        setNotesOpen(false);
                      } catch (e: any) {
                        alert(e?.message || String(e));
                      } finally {
                        setSavingNotes(false);
                      }
                    }}
                  >
                    Salvar
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {erpModalOpen && (
        <div
          className="fixed inset-0 bg-black bg-opacity-30 flex items-center justify-center z-50"
          onClick={() => setErpModalOpen(false)}
        >
          <div className="bg-white w-full max-w-2xl rounded shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="px-4 py-3 border-b flex items-center">
              <div className="font-semibold">{erpModalTitle || 'Retorno ERP'}</div>
              <button className="ml-auto text-gray-500 hover:text-black" onClick={() => setErpModalOpen(false)} aria-label="Fechar">
                ×
              </button>
            </div>
            <div className="p-4">
              {erpModalMessages.length > 0 ? (
                <ul className="list-disc pl-5 space-y-1 text-sm text-gray-800">
                  {erpModalMessages.map((m, idx) => (
                    <li key={idx}>{m}</li>
                  ))}
                </ul>
              ) : (
                <div className="text-sm text-gray-700">Sem mensagens.</div>
              )}
            </div>
            <div className="px-4 py-3 border-t text-right">
              <button className="px-3 py-1.5 border rounded hover:bg-gray-100" onClick={() => setErpModalOpen(false)}>
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
