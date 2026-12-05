import {
  collection, getDocs, getDoc, addDoc, updateDoc, deleteDoc, doc,
  query, orderBy, where, serverTimestamp, increment, deleteField, arrayUnion,
} from 'firebase/firestore';
import { generateOrderNumber, generateOrderNumberMock } from './orderNumber';
import { db } from './firebase';
import type { Product, Order, OrderStatus, CartItem, Purchase, PurchaseItem, Supplier, Settlement, PaymentInfo, CourierAssignment } from '../types';
import { MOCK_PRODUCTS } from './mockData';

const USE_MOCK = import.meta.env.VITE_USE_MOCK === 'true' || !import.meta.env.VITE_FIREBASE_PROJECT_ID;

const PRODUCTS_KEY = 'ch_mock_products';
const ORDERS_KEY = 'ch_dev_orders';
const SEEDED_KEY = 'ch_mock_seeded';
const VERSION_KEY = 'ch_mock_version';
// Bump this whenever MOCK_PRODUCTS schema changes (e.g. new required fields added)
const MOCK_VERSION = '7';

// ─── Mock helpers ────────────────────────────────────────────────────────────

/** Clear stale cached data when the mock schema version changes. */
function checkMockVersion(): void {
  if (localStorage.getItem(VERSION_KEY) !== MOCK_VERSION) {
    localStorage.removeItem(PRODUCTS_KEY);
    localStorage.removeItem(SEEDED_KEY);
    localStorage.setItem(VERSION_KEY, MOCK_VERSION);
  }
}

function initMockProducts(): Product[] {
  checkMockVersion();
  const stored = localStorage.getItem(PRODUCTS_KEY);
  if (stored) {
    try { return JSON.parse(stored) as Product[]; } catch { /* fall through */ }
  }
  const initial = MOCK_PRODUCTS.map(p => ({ ...p }));
  localStorage.setItem(PRODUCTS_KEY, JSON.stringify(initial));
  return initial;
}

function saveMockProducts(products: Product[]): void {
  localStorage.setItem(PRODUCTS_KEY, JSON.stringify(products));
}

// Orders per calendar month (Jan=0 … Dec=11) reflecting candle business seasonality.
// Nov/Dec spike due to holiday gifting; April spike for Sinhala New Year.
const ORDERS_PER_MONTH = [7, 8, 8, 10, 9, 9, 9, 10, 10, 12, 16, 12];

function statusByAge(daysAgo: number, seed: number): OrderStatus {
  if (seed % 12 === 0) return 'cancelled';
  if (daysAgo > 45) return 'delivered';
  if (daysAgo > 20) return seed % 6 === 0 ? 'shipped' : 'delivered';
  if (seed % 20 === 0 && daysAgo > 20) return 'returned';
  if (daysAgo > 10) return 'shipped';
  if (daysAgo > 2)  return 'confirmed';
  return 'pending';
}

function seedMockOrdersIfNeeded(): void {
  if (localStorage.getItem(SEEDED_KEY)) return;

  const products = initMockProducts();
  const names = [
    'Aisha Fernando', 'Priya Perera', 'Nimasha Silva', 'Dinuka Jayawardena',
    'Malini Wickramasinghe', 'Rashmi Karunaratne', 'Harshi Bandara',
    'Chamara De Mel', 'Suthira Rajapaksa', 'Lahiru Herath',
    'Kasuni Wijesinghe', 'Nimal Perera', 'Dilani Samarawickrama',
  ];
  const cities = ['Colombo', 'Kandy', 'Galle', 'Negombo', 'Matara', 'Kurunegala', 'Ratnapura'];
  const districts = ['Colombo', 'Kandy', 'Galle', 'Gampaha', 'Matara', 'Kurunegala', 'Ratnapura'];

  const now = new Date();
  const nowMs = now.getTime();
  const pick = <T,>(arr: T[], seed: number): T => arr[seed % arr.length];

  const orders: object[] = [];
  let globalIdx = 0;

  // Generate orders across the past 12 calendar months
  for (let monthsBack = 11; monthsBack >= 0; monthsBack--) {
    const monthDate = new Date(now.getFullYear(), now.getMonth() - monthsBack, 1);
    const monthIdx = monthDate.getMonth();
    const count = ORDERS_PER_MONTH[monthIdx];
    const daysInMonth = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0).getDate();

    for (let j = 0; j < count; j++) {
      const i = globalIdx++;
      const dayOfMonth = Math.max(1, Math.floor((j / count) * daysInMonth) + 1);
      const orderDate = new Date(monthDate.getFullYear(), monthDate.getMonth(), dayOfMonth, (i * 3) % 22);

      if (orderDate > now) continue; // don't create future orders

      const daysAgo = Math.floor((nowMs - orderDate.getTime()) / 86400000);
      const status = statusByAge(daysAgo, i);

      const itemCount = (i % 3) + 1;
      const items: CartItem[] = [];
      let subtotal = 0;
      for (let k = 0; k < itemCount; k++) {
        const p = products[(i * 7 + k * 3) % products.length];
        const qty = (k % 3) + 1;
        items.push({ productId: p.id, cartKey: p.id, name: p.name, price: p.price, quantity: qty, unit: p.unit, image: p.images[0] });
        subtotal += p.price * qty;
      }

      const name = pick(names, i * 3);
      const city = pick(cities, i * 5);
      const district = pick(districts, i * 5);
      const ts = (nowMs - i * 1000).toString(36).toUpperCase();
      const rnd = (i * 777 + 12345).toString(36).toUpperCase().slice(0, 4);

      orders.push({
        orderNumber: `CH-${ts}-${rnd}`,
        customer: {
          name,
          email: name.toLowerCase().replace(' ', '.') + '@gmail.com',
          phone: `07${((i * 97 + 10000000) % 100000000).toString().padStart(8, '0')}`,
          address: `${(i * 17 + 10) % 200} Main Street`,
          city,
          district,
        },
        items,
        subtotal,
        total: subtotal,
        status,
        createdAt: orderDate.toISOString(),
        userId: null,
      });
    }
  }

  localStorage.setItem(ORDERS_KEY, JSON.stringify(orders));
  localStorage.setItem(SEEDED_KEY, 'true');
}

// ─── Product CRUD ─────────────────────────────────────────────────────────────

export async function adminGetAllProducts(): Promise<Product[]> {
  if (USE_MOCK) return initMockProducts();
  const snap = await getDocs(query(collection(db, 'products'), orderBy('name')));
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as Product));
}

export async function adminAddProduct(product: Omit<Product, 'id'>): Promise<string> {
  if (USE_MOCK) {
    const products = initMockProducts();
    const id = `prod-${Date.now()}`;
    saveMockProducts([...products, { ...product, id }]);
    return id;
  }
  const clean = Object.fromEntries(Object.entries(product).filter(([, v]) => v !== undefined));
  const ref = await addDoc(collection(db, 'products'), clean);
  return ref.id;
}

export async function adminUpdateProduct(id: string, updates: Partial<Product>): Promise<void> {
  if (USE_MOCK) {
    const products = initMockProducts();
    const idx = products.findIndex(p => p.id === id);
    if (idx !== -1) products[idx] = { ...products[idx], ...updates };
    saveMockProducts(products);
    return;
  }
  // Replace undefined values with deleteField() so optional fields are removed cleanly
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const payload: Record<string, any> = {};
  for (const [k, v] of Object.entries(updates)) {
    payload[k] = v === undefined ? deleteField() : v;
  }
  await updateDoc(doc(db, 'products', id), payload);
}

export async function adminDeleteProduct(id: string): Promise<void> {
  if (USE_MOCK) {
    saveMockProducts(initMockProducts().filter(p => p.id !== id));
    return;
  }
  await deleteDoc(doc(db, 'products', id));
}

// ─── Stock management ─────────────────────────────────────────────────────────

// Statuses that mean stock has been committed to the order
const STOCK_ACTIVE: Set<OrderStatus> = new Set(['confirmed', 'shipped', 'delivered']);

/**
 * Adjust product stock for every item in an order.
 * delta = -1 to deduct (on confirmation), +1 to restore (on rollback/cancel).
 * For tiered items stock is stored in base units (grams/ml), so we multiply
 * quantity × tierBase. For simple items stock is in natural units.
 */
async function adjustProductStock(items: CartItem[], delta: -1 | 1): Promise<void> {
  if (USE_MOCK) {
    const products = initMockProducts();
    for (const item of items) {
      if (item.packComponents?.length) {
        for (const comp of item.packComponents) {
          const idx = products.findIndex(p => p.id === comp.productId);
          if (idx !== -1) {
            products[idx] = { ...products[idx], stock: Math.max(0, products[idx].stock + Math.round(comp.quantity * item.quantity * delta)) };
          }
        }
      } else {
        const idx = products.findIndex(p => p.id === item.productId);
        if (idx === -1) continue;
        const baseUnits = item.tierBase ? item.quantity * item.tierBase : item.quantity;
        products[idx] = { ...products[idx], stock: Math.max(0, products[idx].stock + Math.round(baseUnits * delta)) };
      }
    }
    saveMockProducts(products);
    return;
  }
  for (const item of items) {
    if (item.packComponents?.length) {
      for (const comp of item.packComponents) {
        await updateDoc(doc(db, 'products', comp.productId), {
          stock: increment(Math.round(comp.quantity * item.quantity * delta)),
        });
      }
    } else {
      const baseUnits = item.tierBase ? item.quantity * item.tierBase : item.quantity;
      await updateDoc(doc(db, 'products', item.productId), {
        stock: increment(Math.round(baseUnits * delta)),
      });
    }
  }
}

/**
 * Restock only the non-damaged portion of each item.
 * damagedQty maps cartKey → damaged quantity in the same units as CartItem.quantity.
 * Damaged items are written off — not returned to stock.
 */
async function restockWithDamage(
  items: CartItem[],
  damagedQty: Record<string, number>,
): Promise<void> {
  if (USE_MOCK) {
    const products = initMockProducts();
    for (const item of items) {
      const idx = products.findIndex(p => p.id === item.productId);
      if (idx === -1) continue;
      const damaged = Math.min(damagedQty[item.cartKey] ?? 0, item.quantity);
      const restockUnits = Math.round(Math.max(0, item.quantity - damaged) * (item.tierBase ?? 1));
      if (restockUnits > 0) {
        products[idx] = { ...products[idx], stock: products[idx].stock + restockUnits };
      }
    }
    saveMockProducts(products);
    return;
  }
  for (const item of items) {
    const damaged = Math.min(damagedQty[item.cartKey] ?? 0, item.quantity);
    const restockUnits = Math.round(Math.max(0, item.quantity - damaged) * (item.tierBase ?? 1));
    if (restockUnits > 0) {
      await updateDoc(doc(db, 'products', item.productId), { stock: increment(restockUnits) });
    }
  }
}

// ─── Orders ───────────────────────────────────────────────────────────────────

export interface AdminOrder extends Omit<Order, 'createdAt'> {
  id: string;
  orderNumber: string;
  createdAt: string;
}

/**
 * Mock orders are stored without an `id` — adminGetAllOrders synthesizes one
 * from the order number on read. Writes have to match the same way, or they
 * silently update nothing.
 */
function isOrder(o: AdminOrder, orderId: string): boolean {
  return (o.id ?? o.orderNumber) === orderId;
}

export async function adminGetAllOrders(): Promise<AdminOrder[]> {
  if (USE_MOCK) {
    seedMockOrdersIfNeeded();
    const raw = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as (AdminOrder & { createdAt?: string })[];
    return raw
      .map((o, i) => ({
        ...o,
        id: o.orderNumber ?? `order-${i}`,
        orderNumber: o.orderNumber ?? `CH-UNKNOWN-${i}`,
        createdAt: o.createdAt ?? new Date().toISOString(),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  const snap = await getDocs(query(collection(db, 'orders'), orderBy('createdAt', 'desc')));
  return snap.docs.map(d => {
    const data = d.data();
    // Firestore returns createdAt as a Timestamp object; normalize to ISO string
    if (data.createdAt?.toDate) data.createdAt = data.createdAt.toDate().toISOString();
    return { id: d.id, ...data } as AdminOrder;
  });
}

export async function adminPlaceOrder(
  order: Omit<Order, 'id' | 'orderNumber' | 'createdAt'>,
  status: OrderStatus = 'confirmed'
): Promise<string> {
  if (STOCK_ACTIVE.has(status)) {
    await adjustProductStock([...order.items, ...(order.packagingItems ?? [])], -1);
  }

  if (USE_MOCK) {
    const { orderNumber } = generateOrderNumberMock();
    const existing = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]');
    const newOrder = { ...order, orderNumber, status, createdAt: new Date().toISOString() };
    localStorage.setItem(ORDERS_KEY, JSON.stringify([newOrder, ...existing]));
    return orderNumber;
  }

  const { orderNumber, seqNumber } = await generateOrderNumber();

  await addDoc(collection(db, 'orders'), {
    ...order,
    orderNumber,
    seqNumber,
    status,
    source: 'manual',
    createdAt: serverTimestamp(),
  });
  return orderNumber;
}

export async function adminUpdateOrderStatus(
  orderId: string,
  status: OrderStatus,
  damagedQty?: Record<string, number>, // cartKey → damaged qty; only used when status === 'returned'
): Promise<void> {
  if (USE_MOCK) {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[];
    const order = orders.find(o => isOrder(o, orderId));
    if (order) {
      const wasActive = STOCK_ACTIVE.has(order.status as OrderStatus);
      const willBeActive = STOCK_ACTIVE.has(status);
      const allItems = [...order.items, ...(order.packagingItems ?? [])];
      if (!wasActive && willBeActive) {
        await adjustProductStock(allItems, -1);
      } else if (wasActive && !willBeActive) {
        if (status === 'returned' && damagedQty) {
          await restockWithDamage(allItems, damagedQty);
        } else {
          await adjustProductStock(allItems, 1);
        }
      }
    }
    const damagedRecord = damagedQty
      ? Object.entries(damagedQty)
          .filter(([, qty]) => qty > 0)
          .map(([cartKey, qty]) => ({ cartKey, damagedQty: qty }))
      : undefined;
    localStorage.setItem(
      ORDERS_KEY,
      JSON.stringify(orders.map(o => {
        if (!isOrder(o, orderId)) return o;
        return { ...o, status, ...(damagedRecord?.length ? { damagedItems: damagedRecord } : {}) };
      }))
    );
    return;
  }
  await updateDoc(doc(db, 'orders', orderId), {
    status,
    statusHistory: arrayUnion({ status, at: new Date().toISOString() }),
  });
}

/**
 * Update order items (and packaging items) with proper stock reconciliation.
 * If the order is in a STOCK_ACTIVE status, restores old items and deducts new ones.
 */
/**
 * An order-level discount. `label` is what the customer sees on the order —
 * a promo code they used, or "Admin Discount" when staff set the figure.
 * An amount of 0 clears the discount off the order entirely.
 */
export interface OrderDiscount {
  amount: number;
  label?: string;
}

export async function adminUpdateOrderItems(
  orderId: string,
  newItems: CartItem[],
  newPackagingItems: CartItem[],
  newSubtotal: number,
  newTotal: number,
  newDeliveryFee?: number,
  newDiscount?: OrderDiscount,
): Promise<void> {
  if (USE_MOCK) {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[];
    const order = orders.find(o => isOrder(o, orderId));
    if (order && STOCK_ACTIVE.has(order.status as OrderStatus)) {
      const oldAllItems = [...order.items, ...(order.packagingItems ?? [])];
      const newAllItems = [...newItems, ...newPackagingItems];
      await adjustProductStock(oldAllItems, 1);
      await adjustProductStock(newAllItems, -1);
    }
    localStorage.setItem(
      ORDERS_KEY,
      JSON.stringify(orders.map(o => {
        if (!isOrder(o, orderId)) return o;
        const updated = { ...o, items: newItems, subtotal: newSubtotal, total: newTotal } as AdminOrder;
        if (newDeliveryFee !== undefined) updated.deliveryFee = newDeliveryFee;
        if (newPackagingItems.length > 0) updated.packagingItems = newPackagingItems;
        else delete updated.packagingItems;
        if (newDiscount) {
          if (newDiscount.amount > 0) {
            updated.promoDiscount = newDiscount.amount;
            if (newDiscount.label) updated.promoCode = newDiscount.label;
          } else {
            delete updated.promoDiscount;
            delete updated.promoCode;
          }
        }
        return updated;
      })),
    );
    return;
  }

  const payload: Record<string, unknown> = {
    items: newItems,
    packagingItems: newPackagingItems.length > 0 ? newPackagingItems : null,
    subtotal: newSubtotal,
    total: newTotal,
  };
  if (newDeliveryFee !== undefined) payload.deliveryFee = newDeliveryFee;
  if (newDiscount) {
    if (newDiscount.amount > 0) {
      payload.promoDiscount = newDiscount.amount;
      if (newDiscount.label) payload.promoCode = newDiscount.label;
    } else {
      // Dropping the discount has to remove the fields, not zero them, or the
      // order keeps showing a discount line worth nothing.
      payload.promoDiscount = deleteField();
      payload.promoCode = deleteField();
    }
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await updateDoc(doc(db, 'orders', orderId), payload as any);
}

/**
 * Permanently remove an order. Only cancelled orders can go: anything else may
 * still hold stock or money, and a delivered order is the record of a sale.
 *
 * Stock is deliberately untouched — leaving STOCK_ACTIVE on the way to
 * cancelled already restored it, so adjusting again here would double-count.
 * The year's order-number counter is not rewound either; sequence numbers are
 * never reused.
 */
export async function adminDeleteOrder(orderId: string): Promise<void> {
  const orders = USE_MOCK
    ? (JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[])
    : await adminGetAllOrders();
  const order = orders.find(o => isOrder(o, orderId));
  if (!order) throw new Error('Order not found.');
  if (order.status !== 'cancelled') {
    throw new Error('Only cancelled orders can be deleted.');
  }

  if (USE_MOCK) {
    localStorage.setItem(ORDERS_KEY, JSON.stringify(orders.filter(o => !isOrder(o, orderId))));
    return;
  }
  await deleteDoc(doc(db, 'orders', orderId));
}

export async function adminUpdateOrderField(
  orderId: string,
  fields: Partial<AdminOrder>,
): Promise<void> {
  if (USE_MOCK) {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[];
    localStorage.setItem(
      ORDERS_KEY,
      JSON.stringify(orders.map(o => (isOrder(o, orderId) ? { ...o, ...fields } : o))),
    );
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await updateDoc(doc(db, 'orders', orderId), fields as any);
}

// ─── Analytics ────────────────────────────────────────────────────────────────

/** Shipping we actually paid the courier, falling back to what we charged. */
function orderShippingCost(order: AdminOrder): number {
  return order.courierInvoice?.actualShippingFee ?? order.deliveryFee ?? 0;
}

/**
 * Revenue kept from an order, after paying the courier.
 * A returned parcel collects nothing but still costs the shipping fee, so it
 * contributes a loss rather than its order total.
 */
function orderRevenue(order: AdminOrder): number {
  if (order.status === 'returned') return -orderShippingCost(order);
  return order.total - orderShippingCost(order);
}

/**
 * Low stock test mirroring the Products list: thresholds are expressed in
 * display units (kg / L) while stock is held in base units (g / ml).
 */
function isLowStock(p: Product): boolean {
  const mult = (p.unit === 'kg' || p.unit === 'L') ? 1000 : 1;
  const threshold = p.lowStockThreshold ?? (mult > 1 ? 0.5 : 20);
  return p.stock / mult < threshold;
}

export interface StockValueEntry {
  category: string;
  value: number;
}

export interface AnalyticsData {
  totalRevenue: number;
  totalOrders: number;
  totalProducts: number;
  lowStockCount: number;
  pendingOrders: number;
  revenueByDay: { date: string; revenue: number }[];
  ordersByStatus: { status: string; count: number }[];
  topProducts: { name: string; quantity: number; revenue: number }[];
  revenueByCategory: { category: string; revenue: number }[];
  stockValue: number;
  stockValueByCategory: StockValueEntry[];
  stockValueMissingCost: number;
}

export async function getAnalytics(): Promise<AnalyticsData> {
  const [orders, products] = await Promise.all([adminGetAllOrders(), adminGetAllProducts()]);

  const active = orders.filter(o => o.status !== 'cancelled');
  // Returned orders still count toward revenue (as a shipping loss), but no
  // goods changed hands, so they are excluded from product/category sales.
  const sold = active.filter(o => o.status !== 'returned');
  const totalRevenue = active.reduce((sum, o) => sum + orderRevenue(o), 0);
  const totalOrders = orders.length;
  const totalProducts = products.length;
  const lowStockCount = products.filter(isLowStock).length;
  const pendingOrders = orders.filter(o => o.status === 'pending').length;

  // Revenue by day — last 30 days
  const dayMap = new Map<string, number>();
  const now = new Date();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    dayMap.set(d.toISOString().slice(0, 10), 0);
  }
  for (const o of active) {
    const day = o.createdAt?.slice(0, 10);
    if (day && dayMap.has(day)) dayMap.set(day, (dayMap.get(day) ?? 0) + orderRevenue(o));
  }
  const revenueByDay = Array.from(dayMap.entries()).map(([date, revenue]) => ({ date, revenue }));

  // Orders by status
  const statusMap = new Map<string, number>();
  for (const o of orders) statusMap.set(o.status, (statusMap.get(o.status) ?? 0) + 1);
  const ordersByStatus = Array.from(statusMap.entries()).map(([status, count]) => ({ status, count }));

  // Top products by revenue
  const productMap = new Map<string, { name: string; quantity: number; revenue: number }>();
  for (const o of sold) {
    for (const item of o.items) {
      const e = productMap.get(item.productId) ?? { name: item.name, quantity: 0, revenue: 0 };
      e.quantity += item.quantity;
      e.revenue += item.price * item.quantity;
      productMap.set(item.productId, e);
    }
  }
  const topProducts = Array.from(productMap.values())
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 5);

  // Revenue by category
  const catMap = new Map<string, number>();
  const productById = new Map(products.map(p => [p.id, p]));
  for (const o of sold) {
    for (const item of o.items) {
      const cat = productById.get(item.productId)?.category ?? 'other';
      catMap.set(cat, (catMap.get(cat) ?? 0) + item.price * item.quantity);
    }
  }
  const revenueByCategory = Array.from(catMap.entries())
    .map(([category, revenue]) => ({ category, revenue }))
    .sort((a, b) => b.revenue - a.revenue);

  // Stock value — stock × averageCost (both in base units)
  let stockValue = 0;
  let stockValueMissingCost = 0;
  const catValueMap = new Map<string, number>();
  for (const p of products) {
    if (p.averageCost !== undefined) {
      const val = p.stock * p.averageCost;
      stockValue += val;
      const cat = p.isPackaging ? 'packaging' : p.category;
      catValueMap.set(cat, (catValueMap.get(cat) ?? 0) + val);
    } else {
      stockValueMissingCost++;
    }
  }
  const stockValueByCategory = Array.from(catValueMap.entries())
    .map(([category, value]) => ({ category, value }))
    .sort((a, b) => b.value - a.value);

  return {
    totalRevenue, totalOrders, totalProducts, lowStockCount, pendingOrders,
    revenueByDay, ordersByStatus, topProducts, revenueByCategory,
    stockValue: Math.round(stockValue),
    stockValueByCategory,
    stockValueMissingCost,
  };
}

// ─── Product Analytics ────────────────────────────────────────────────────────

// Seasonal demand multipliers (Jan=0 … Dec=11) for a candle/craft supply business.
// Higher values = higher than average demand that month.
export const SEASONAL_MULTIPLIERS = [
  0.85, // Jan — post-holiday
  0.90, // Feb
  0.95, // Mar
  1.05, // Apr — Sinhala New Year
  0.95, // May
  0.90, // Jun
  0.95, // Jul
  1.00, // Aug
  1.05, // Sep
  1.10, // Oct
  1.30, // Nov — holiday gifting starts
  1.40, // Dec — Christmas / New Year peak
];

export const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

/** Convert a cart item to its equivalent quantity in base units (grams, ml, or raw count). */
function itemBaseQty(item: CartItem): number {
  if (item.tierBase) return item.quantity * item.tierBase;
  // Parse unit strings like "250g", "1 kg+", "50ml", "1 L"
  const m = item.unit.match(/^([\d.]+)\s*(g|ml|kg|L)\+?$/i);
  if (m) {
    const n = parseFloat(m[1]);
    const u = m[2].toLowerCase();
    if (u === 'kg') return item.quantity * n * 1000;
    if (u === 'l')  return item.quantity * n * 1000;
    return item.quantity * n;
  }
  return item.quantity;
}

/** Weighted prediction for next month using last-3-months data + seasonal adjustment. */
function predictNextMonthQty(monthlyData: { qty: number; month: string }[], nextMonthIdx: number): number {
  const withData = monthlyData.filter(m => m.qty > 0);
  if (withData.length === 0) return 0;

  const recent = withData.slice(-3);
  // Weights: most recent = 50%, middle = 30%, oldest = 20%
  const rawWeights = [0.5, 0.3, 0.2].slice(0, recent.length).reverse();
  const wSum = rawWeights.reduce((a, b) => a + b, 0);
  const weightedAvg = recent.reduce((s, m, i) => s + m.qty * rawWeights[i] / wSum, 0);

  // De-seasonalise based on last data month, then re-apply next month's multiplier
  const lastMonthIdx = new Date(recent[recent.length - 1].month + '-01').getMonth();
  const baserate = SEASONAL_MULTIPLIERS[lastMonthIdx] > 0
    ? weightedAvg / SEASONAL_MULTIPLIERS[lastMonthIdx]
    : weightedAvg;
  return Math.ceil(baserate * SEASONAL_MULTIPLIERS[nextMonthIdx]);
}

export interface ProductMonthlyStats {
  productId: string;
  name: string;
  category: string;
  unit: string;
  displayUnit: string;  // "kg" for wax, "ml" for oils, natural unit for simple
  isTiered: boolean;
  currentStock: number;
  monthlyData: { month: string; label: string; qty: number; revenue: number }[];
  totalQty: number;
  totalRevenue: number;
  avgMonthlySales: number;
  predictedNextMonth: number;
  nextMonthLabel: string;
  stockCoverage: number; // months of stock at predicted rate
  stockStatus: 'sufficient' | 'order-soon' | 'critical';
}

export async function getProductAnalytics(lookbackMonths = 6): Promise<ProductMonthlyStats[]> {
  const [orders, products] = await Promise.all([adminGetAllOrders(), adminGetAllProducts()]);
  // Returned stock came back on the shelf, so it is not demand to reorder against.
  const active = orders.filter(o => o.status !== 'cancelled' && o.status !== 'returned');

  const now = new Date();
  const nextMonthDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const nextMonthIdx = nextMonthDate.getMonth();
  const nextMonthLabel = nextMonthDate.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

  // Build ordered list of month keys and short labels
  const months: string[] = [];
  const monthLabels: string[] = [];
  for (let i = lookbackMonths - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() - i, 1));
    months.push(d.toISOString().slice(0, 7));
    monthLabels.push(d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }));
  }

  // Aggregate per product per month
  const productMonthMap = new Map<string, Map<string, { qty: number; revenue: number }>>();

  for (const order of active) {
    const orderMonth = (order.createdAt as string)?.slice(0, 7);
    if (!orderMonth || !months.includes(orderMonth)) continue;
    for (const item of order.items) {
      if (!productMonthMap.has(item.productId)) {
        productMonthMap.set(item.productId, new Map(months.map(m => [m, { qty: 0, revenue: 0 }])));
      }
      const mm = productMonthMap.get(item.productId)!;
      const cur = mm.get(orderMonth) ?? { qty: 0, revenue: 0 };
      cur.qty += itemBaseQty(item);
      cur.revenue += item.price * item.quantity;
      mm.set(orderMonth, cur);
    }
  }

  const result: ProductMonthlyStats[] = [];

  for (const product of products) {
    const mm = productMonthMap.get(product.id);
    if (!mm) continue;

    const monthlyData = months.map((m, idx) => ({
      month: m,
      label: monthLabels[idx],
      qty: mm.get(m)?.qty ?? 0,
      revenue: mm.get(m)?.revenue ?? 0,
    }));

    const totalQty = monthlyData.reduce((s, x) => s + x.qty, 0);
    const totalRevenue = monthlyData.reduce((s, x) => s + x.revenue, 0);
    if (totalQty === 0) continue;

    const isTiered = Boolean(product.priceTiers?.length);
    const bulkTier = product.priceTiers?.find(t => t.isBulk);
    const displayUnit = isTiered
      ? (bulkTier?.inputUnit ?? product.priceTiers![0].inputUnit)
      : product.unit;

    const avgMonthlySales = totalQty / lookbackMonths;
    const predicted = predictNextMonthQty(monthlyData, nextMonthIdx);
    const stockCoverage = predicted > 0 ? product.stock / predicted : 99;
    const stockStatus: ProductMonthlyStats['stockStatus'] =
      stockCoverage >= 2 ? 'sufficient' : stockCoverage >= 1 ? 'order-soon' : 'critical';

    result.push({
      productId: product.id, name: product.name, category: product.category,
      unit: product.unit, displayUnit, isTiered,
      currentStock: product.stock, monthlyData,
      totalQty, totalRevenue, avgMonthlySales,
      predictedNextMonth: predicted, nextMonthLabel,
      stockCoverage, stockStatus,
    });
  }

  return result.sort((a, b) => b.totalRevenue - a.totalRevenue);
}

// ─── Purchases ────────────────────────────────────────────────────────────────

const PURCHASES_KEY = 'ch_mock_purchases';
const SETTLEMENTS_KEY = 'ch_mock_settlements';
const PURCHASES_SEEDED_KEY = 'ch_purchases_seeded';

function generatePurchaseNumber(): string {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).substring(2, 5).toUpperCase();
  return `PO-${ts}-${rand}`;
}

/** Returns cost per base stock unit (per g, per ml, or per piece). */
function baseCostRate(product: Product): number {
  if (product.priceTiers?.length) {
    const t = product.priceTiers[0];
    return (t.price / t.qty) * 0.40;
  }
  return product.price * 0.40;
}

/** Seed sample purchase history and set averageCost on all products. Runs once. */
function seedMockPurchasesIfNeeded(): void {
  if (localStorage.getItem(PURCHASES_SEEDED_KEY)) return;

  const products = initMockProducts();

  // Set averageCost ≈ 40% of base selling rate for every product
  const withCosts = products.map(p => ({
    ...p,
    averageCost: parseFloat(baseCostRate(p).toFixed(4)),
  }));
  saveMockProducts(withCosts);

  const productMap = new Map(withCosts.map(p => [p.id, p]));
  const regular = withCosts.filter(p => !p.isPackaging);
  const pkg = withCosts.filter(p => p.isPackaging);

  type SeedLine = { productId: string; qty: number; pct: number };
  type SeedDef = { daysAgo: number; supplier: string; lines: SeedLine[] };

  function linesFor(cat: string, qty: number, pct: number, limit = 99): SeedLine[] {
    return regular.filter(p => p.category === cat).slice(0, limit).map(p => ({ productId: p.id, qty, pct }));
  }

  const seeds: SeedDef[] = [
    { daysAgo: 130, supplier: 'Lanka Wax Imports',  lines: linesFor('wax', 5000, 0.38, 2) },
    { daysAgo: 100, supplier: 'Fragrance World',    lines: linesFor('fragrance', 300, 0.40, 3) },
    { daysAgo: 80,  supplier: 'Craft Supplies LK',  lines: [...linesFor('wicks', 100, 0.42, 2), ...linesFor('dye', 50, 0.40, 1)] },
    { daysAgo: 60,  supplier: 'Lanka Wax Imports',  lines: linesFor('wax', 8000, 0.36) },
    { daysAgo: 45,  supplier: 'Glass & More',       lines: linesFor('molds', 30, 0.50, 2) },
    { daysAgo: 28,  supplier: 'Fragrance World',    lines: linesFor('fragrance', 200, 0.38, 4) },
    { daysAgo: 14,  supplier: 'Craft Supplies LK',  lines: linesFor('tools', 10, 0.55, 2) },
    { daysAgo: 7,   supplier: 'Box & Pack',         lines: pkg.map(p => ({ productId: p.id, qty: 100, pct: 0.60 })) },
  ];

  const now = new Date();
  const purchases: Purchase[] = [];

  seeds.forEach((seed, idx) => {
    const validLines = seed.lines.filter(l => productMap.has(l.productId));
    if (!validLines.length) return;

    const date = new Date(now);
    date.setDate(date.getDate() - seed.daysAgo);

    const items: PurchaseItem[] = validLines.map(l => {
      const p = productMap.get(l.productId)!;
      const unit = p.priceTiers?.length ? p.priceTiers[0].inputUnit : p.unit;
      const costPerUnit = parseFloat((baseCostRate(p) * (l.pct / 0.40)).toFixed(4));
      return {
        productId: l.productId,
        name: p.name,
        quantity: l.qty,
        unit,
        costPerUnit,
        totalCost: parseFloat((l.qty * costPerUnit).toFixed(2)),
      };
    });

    purchases.push({
      id: `po-seed-${idx}`,
      purchaseNumber: `PO-SEED-${String(idx + 1).padStart(3, '0')}`,
      date: date.toISOString().slice(0, 10),
      items,
      totalCost: parseFloat(items.reduce((s, i) => s + i.totalCost, 0).toFixed(2)),
      supplier: seed.supplier,
      createdAt: date.toISOString(),
    });
  });

  localStorage.setItem(PURCHASES_KEY, JSON.stringify(purchases));
  localStorage.setItem(PURCHASES_SEEDED_KEY, 'true');
}

export async function adminGetAllPurchases(): Promise<Purchase[]> {
  if (USE_MOCK) {
    seedMockPurchasesIfNeeded();
    const raw = JSON.parse(localStorage.getItem(PURCHASES_KEY) ?? '[]') as Purchase[];
    return raw.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  const snap = await getDocs(query(collection(db, 'purchases'), orderBy('createdAt', 'desc')));
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as Purchase));
}

export async function adminRecordPurchase(
  purchase: Omit<Purchase, 'id' | 'purchaseNumber' | 'createdAt'>,
): Promise<string> {
  const purchaseNumber = generatePurchaseNumber();

  if (USE_MOCK) {
    const products = initMockProducts();

    for (const item of purchase.items) {
      const idx = products.findIndex(p => p.id === item.productId);
      if (idx === -1) continue;
      const p = products[idx];
      const baseQty  = toBaseUnits(item.quantity, item.unit);
      const baseCost = toBaseCost(item.costPerUnit, item.unit);
      const currentCost = p.averageCost ?? baseCost;
      const newAvgCost = p.stock > 0
        ? (p.stock * currentCost + baseQty * baseCost) / (p.stock + baseQty)
        : baseCost;
      products[idx] = { ...p, stock: p.stock + baseQty, averageCost: parseFloat(newAvgCost.toFixed(4)) };
    }

    saveMockProducts(products);

    const existing = JSON.parse(localStorage.getItem(PURCHASES_KEY) ?? '[]');
    const newPurchase: Purchase = {
      ...purchase,
      id: `po-${Date.now()}`,
      purchaseNumber,
      createdAt: new Date().toISOString(),
    };
    localStorage.setItem(PURCHASES_KEY, JSON.stringify([newPurchase, ...existing]));
    return purchaseNumber;
  }

  await addDoc(collection(db, 'purchases'), { ...purchase, purchaseNumber, createdAt: serverTimestamp() });

  // Update stock + WAC for each purchased item
  for (const item of purchase.items) {
    const productRef = doc(db, 'products', item.productId);
    const snap = await getDoc(productRef);
    if (!snap.exists()) continue;
    const p = snap.data() as Product;
    const baseQty  = toBaseUnits(item.quantity, item.unit);
    const baseCost = toBaseCost(item.costPerUnit, item.unit);
    const currentCost = p.averageCost ?? baseCost;
    const newAvgCost = p.stock > 0
      ? (p.stock * currentCost + baseQty * baseCost) / (p.stock + baseQty)
      : baseCost;
    await updateDoc(productRef, { stock: increment(baseQty), averageCost: parseFloat(newAvgCost.toFixed(4)) });
  }

  return purchaseNumber;
}

// ─── Profit Analytics ─────────────────────────────────────────────────────────

export interface ProfitAnalytics {
  totalPurchaseCost: number;
  totalCOGS: number;
  totalRevenue: number;
  totalProfit: number;
  profitMargin: number;             // percentage
  profitByDay: { date: string; revenue: number; cogs: number; profit: number }[];
  purchasesByDay: { date: string; cost: number }[];
  profitByCategory: { category: string; revenue: number; cogs: number; profit: number }[];
}

function orderItemCOGS(item: CartItem, productMap: Map<string, Product>): number {
  // For pack items (fixed or selectable), sum actual component costs
  if (item.packComponents?.length) {
    const componentCOGS = item.packComponents.reduce((s, comp) => {
      const cp = productMap.get(comp.productId);
      const cost = cp?.averageCost ?? (cp?.price ?? 0) * 0.40;
      return s + comp.quantity * cost;
    }, 0);
    return item.quantity * componentCOGS;
  }
  const p = productMap.get(item.productId);
  const cost = p?.averageCost ?? (p?.price ?? item.price) * 0.40;
  const baseUnits = item.tierBase ? item.quantity * item.tierBase : item.quantity;
  return baseUnits * cost;
}

/**
 * Cost of goods for an order, including packing materials.
 * A returned order only loses the items recorded as damaged — everything else
 * went back into stock by adminUpdateOrderStatus, so it costs nothing.
 */
function orderCOGS(order: AdminOrder, productMap: Map<string, Product>): number {
  const allItems = [...order.items, ...(order.packagingItems ?? [])];
  if (order.status !== 'returned') {
    return allItems.reduce((s, i) => s + orderItemCOGS(i, productMap), 0);
  }
  const damaged = new Map((order.damagedItems ?? []).map(d => [d.cartKey, d.damagedQty]));
  return allItems.reduce((s, i) => {
    const qty = damaged.get(i.cartKey) ?? 0;
    return qty > 0 ? s + orderItemCOGS({ ...i, quantity: qty }, productMap) : s;
  }, 0);
}

export async function getProfitAnalytics(): Promise<ProfitAnalytics> {
  const [orders, products, purchases] = await Promise.all([
    adminGetAllOrders(),
    adminGetAllProducts(),
    adminGetAllPurchases(),
  ]);

  const active = orders.filter(o => o.status !== 'cancelled');
  const sold = active.filter(o => o.status !== 'returned');
  const productMap = new Map(products.map(p => [p.id, p]));

  let totalCOGS = 0;
  let totalRevenue = 0;
  for (const order of active) {
    totalRevenue += orderRevenue(order);
    totalCOGS += orderCOGS(order, productMap);
  }

  const totalProfit = totalRevenue - totalCOGS;
  const profitMargin = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0;
  const totalPurchaseCost = purchases.reduce((s, p) => s + p.totalCost, 0);

  // By day — last 30 days
  const now = new Date();
  const dayMap = new Map<string, { revenue: number; cogs: number }>();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now); d.setDate(d.getDate() - i);
    dayMap.set(d.toISOString().slice(0, 10), { revenue: 0, cogs: 0 });
  }
  for (const order of active) {
    const day = (order.createdAt as string)?.slice(0, 10);
    if (!day || !dayMap.has(day)) continue;
    const cur = dayMap.get(day)!;
    cur.revenue += orderRevenue(order);
    cur.cogs += orderCOGS(order, productMap);
  }
  const profitByDay = Array.from(dayMap.entries()).map(([date, { revenue, cogs }]) => ({
    date, revenue: Math.round(revenue), cogs: Math.round(cogs), profit: Math.round(revenue - cogs),
  }));

  // Purchases by day — last 30 days
  const purchDayMap = new Map<string, number>();
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now); d.setDate(d.getDate() - i);
    purchDayMap.set(d.toISOString().slice(0, 10), 0);
  }
  for (const p of purchases) {
    if (purchDayMap.has(p.date)) purchDayMap.set(p.date, (purchDayMap.get(p.date) ?? 0) + p.totalCost);
  }
  const purchasesByDay = Array.from(purchDayMap.entries()).map(([date, cost]) => ({ date, cost: Math.round(cost) }));

  // By category
  const catMap = new Map<string, { revenue: number; cogs: number }>();
  for (const order of sold) {
    for (const item of order.items) {
      const cat = productMap.get(item.productId)?.category ?? 'other';
      const cur = catMap.get(cat) ?? { revenue: 0, cogs: 0 };
      cur.revenue += item.price * item.quantity;
      cur.cogs += orderItemCOGS(item, productMap);
      catMap.set(cat, cur);
    }
  }
  const profitByCategory = Array.from(catMap.entries())
    .map(([category, { revenue, cogs }]) => ({
      category,
      revenue: Math.round(revenue),
      cogs: Math.round(cogs),
      profit: Math.round(revenue - cogs),
    }))
    .sort((a, b) => b.profit - a.profit);

  return {
    totalPurchaseCost: Math.round(totalPurchaseCost),
    totalCOGS: Math.round(totalCOGS),
    totalRevenue: Math.round(totalRevenue),
    totalProfit: Math.round(totalProfit),
    profitMargin: parseFloat(profitMargin.toFixed(1)),
    profitByDay,
    purchasesByDay,
    profitByCategory,
  };
}

// Convert purchase display qty/cost to base units (g/ml).
// Purchases are entered in human-friendly units (kg, L) but stock is in base units (g, ml).
function toBaseUnits(qty: number, unit: string): number {
  return (unit === 'kg' || unit === 'L') ? qty * 1000 : qty;
}
function toBaseCost(costPerUnit: number, unit: string): number {
  return (unit === 'kg' || unit === 'L') ? costPerUnit / 1000 : costPerUnit;
}

// ─── Purchase edit / delete ───────────────────────────────────────────────────

/** Edit a purchase: reverses old stock, then applies new stock + WAC update. */
export async function adminUpdatePurchase(
  purchaseId: string,
  updated: Omit<Purchase, 'id' | 'purchaseNumber' | 'createdAt'>,
): Promise<void> {
  if (USE_MOCK) {
    const purchases = JSON.parse(localStorage.getItem(PURCHASES_KEY) ?? '[]') as Purchase[];
    const old = purchases.find(p => p.id === purchaseId);
    if (!old) return;

    const products = initMockProducts();

    // Step 1 – reverse old items (decrease stock; floor at 0)
    for (const item of old.items) {
      const idx = products.findIndex(p => p.id === item.productId);
      if (idx !== -1) {
        const baseQty = toBaseUnits(item.quantity, item.unit);
        products[idx] = { ...products[idx], stock: Math.max(0, products[idx].stock - baseQty) };
      }
    }

    // Step 2 – apply new items (increase stock + WAC)
    for (const item of updated.items) {
      const idx = products.findIndex(p => p.id === item.productId);
      if (idx === -1) continue;
      const p = products[idx];
      const baseQty  = toBaseUnits(item.quantity, item.unit);
      const baseCost = toBaseCost(item.costPerUnit, item.unit);
      const currentCost = p.averageCost ?? baseCost;
      const newAvgCost = p.stock > 0
        ? (p.stock * currentCost + baseQty * baseCost) / (p.stock + baseQty)
        : baseCost;
      products[idx] = { ...p, stock: p.stock + baseQty, averageCost: parseFloat(newAvgCost.toFixed(4)) };
    }

    saveMockProducts(products);
    localStorage.setItem(
      PURCHASES_KEY,
      JSON.stringify(purchases.map(p => p.id !== purchaseId ? p : { ...p, ...updated })),
    );
    return;
  }

  // Firebase: reverse old stock, apply new stock + WAC, update document
  const oldSnap = await getDoc(doc(db, 'purchases', purchaseId));
  if (oldSnap.exists()) {
    const old = oldSnap.data() as Purchase;
    for (const item of old.items) {
      const baseQty = toBaseUnits(item.quantity, item.unit);
      await updateDoc(doc(db, 'products', item.productId), { stock: increment(-baseQty) });
    }
  }
  for (const item of updated.items) {
    const productRef = doc(db, 'products', item.productId);
    const snap = await getDoc(productRef);
    if (!snap.exists()) continue;
    const p = snap.data() as Product;
    const baseQty  = toBaseUnits(item.quantity, item.unit);
    const baseCost = toBaseCost(item.costPerUnit, item.unit);
    const currentCost = p.averageCost ?? baseCost;
    const newAvgCost = p.stock > 0
      ? (p.stock * currentCost + baseQty * baseCost) / (p.stock + baseQty)
      : baseCost;
    await updateDoc(productRef, { stock: increment(baseQty), averageCost: parseFloat(newAvgCost.toFixed(4)) });
  }
  await updateDoc(doc(db, 'purchases', purchaseId), { ...updated });
}

/** Delete a purchase: reverses its stock contribution. WAC stays as-is (conservative). */
export async function adminDeletePurchase(purchaseId: string): Promise<void> {
  if (USE_MOCK) {
    const purchases = JSON.parse(localStorage.getItem(PURCHASES_KEY) ?? '[]') as Purchase[];
    const purchase = purchases.find(p => p.id === purchaseId);
    if (purchase) {
      const products = initMockProducts();
      for (const item of purchase.items) {
        const idx = products.findIndex(p => p.id === item.productId);
        if (idx !== -1) {
          const baseQty = toBaseUnits(item.quantity, item.unit);
          products[idx] = { ...products[idx], stock: Math.max(0, products[idx].stock - baseQty) };
        }
      }
      saveMockProducts(products);
    }
    localStorage.setItem(PURCHASES_KEY, JSON.stringify(purchases.filter(p => p.id !== purchaseId)));
    return;
  }
  const snap = await getDoc(doc(db, 'purchases', purchaseId));
  if (snap.exists()) {
    const purchase = snap.data() as Purchase;
    for (const item of purchase.items) {
      const baseQty = toBaseUnits(item.quantity, item.unit);
      await updateDoc(doc(db, 'products', item.productId), { stock: increment(-baseQty) });
    }
  }
  await deleteDoc(doc(db, 'purchases', purchaseId));
}

// ─── Suppliers ────────────────────────────────────────────────────────────────

const SUPPLIERS_KEY = 'ch_mock_suppliers';
const SUPPLIERS_SEEDED_KEY = 'ch_suppliers_seeded';

function seedMockSuppliersIfNeeded(): void {
  if (localStorage.getItem(SUPPLIERS_SEEDED_KEY)) return;
  const seeds: Supplier[] = [
    { id: 'sup-1', name: 'Lanka Wax Imports',  phone: '0112345678', notes: 'Main wax supplier' },
    { id: 'sup-2', name: 'Fragrance World',     phone: '0119876543', notes: 'Essential oils & fragrances' },
    { id: 'sup-3', name: 'Craft Supplies LK',   phone: '0114567890' },
    { id: 'sup-4', name: 'Glass & More',        phone: '0117654321', notes: 'Glass containers & jars' },
    { id: 'sup-5', name: 'Box & Pack',          phone: '0112233445', notes: 'Packaging materials' },
  ];
  localStorage.setItem(SUPPLIERS_KEY, JSON.stringify(seeds));
  localStorage.setItem(SUPPLIERS_SEEDED_KEY, 'true');
}

export async function adminGetAllSuppliers(): Promise<Supplier[]> {
  if (USE_MOCK) {
    seedMockSuppliersIfNeeded();
    return JSON.parse(localStorage.getItem(SUPPLIERS_KEY) ?? '[]') as Supplier[];
  }
  const snap = await getDocs(query(collection(db, 'suppliers'), orderBy('name')));
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as Supplier));
}

export async function adminSaveSupplier(supplier: Omit<Supplier, 'id'> & { id?: string }): Promise<Supplier> {
  if (USE_MOCK) {
    const list = JSON.parse(localStorage.getItem(SUPPLIERS_KEY) ?? '[]') as Supplier[];
    if (supplier.id) {
      const updated = list.map(s => s.id === supplier.id ? ({ ...supplier, id: supplier.id } as Supplier) : s);
      localStorage.setItem(SUPPLIERS_KEY, JSON.stringify(updated));
      return supplier as Supplier;
    }
    const created: Supplier = { ...supplier, id: `sup-${Date.now()}` };
    localStorage.setItem(SUPPLIERS_KEY, JSON.stringify([...list, created]));
    return created;
  }
  if (supplier.id) {
    await updateDoc(doc(db, 'suppliers', supplier.id), { ...supplier });
    return supplier as Supplier;
  }
  const ref = await addDoc(collection(db, 'suppliers'), supplier);
  return { ...supplier, id: ref.id };
}

export async function adminDeleteSupplier(id: string): Promise<void> {
  if (USE_MOCK) {
    const list = JSON.parse(localStorage.getItem(SUPPLIERS_KEY) ?? '[]') as Supplier[];
    localStorage.setItem(SUPPLIERS_KEY, JSON.stringify(list.filter(s => s.id !== id)));
    return;
  }
  await deleteDoc(doc(db, 'suppliers', id));
}

// ─── Per-order profit ─────────────────────────────────────────────────────────

export interface OrderProfitBreakdown {
  itemBreakdown: { name: string; unit: string; quantity: number; revenue: number; cogs: number; profit: number }[];
  packagingBreakdown: { name: string; unit: string; quantity: number; cogs: number }[];
  subtotal: number;
  deliveryFee: number;
  actualShippingFee?: number;
  discount: number;
  total: number;
  totalCOGS: number;
  grossProfit: number;
  profitMargin: number;
}

// ─── Monthly stats ────────────────────────────────────────────────────────────

export interface MonthlyStats {
  month: string;       // YYYY-MM
  label: string;       // "Jun 25"
  orders: number;      // non-cancelled orders
  revenue: number;
  cogs: number;
  profit: number;
  profitMargin: number;
  purchaseCost: number;
}

export async function getMonthlyStats(lookbackMonths = 12): Promise<MonthlyStats[]> {
  const [orders, products, purchases] = await Promise.all([
    adminGetAllOrders(),
    adminGetAllProducts(),
    adminGetAllPurchases(),
  ]);

  const active = orders.filter(o => o.status !== 'cancelled');
  const productMap = new Map(products.map(p => [p.id, p]));

  const now = new Date();
  const months: { key: string; label: string }[] = [];
  for (let i = lookbackMonths - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() - i, 1));
    months.push({ key: d.toISOString().slice(0, 7), label: d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }) });
  }

  const monthMap = new Map<string, { orders: number; revenue: number; cogs: number; purchaseCost: number }>();
  for (const m of months) monthMap.set(m.key, { orders: 0, revenue: 0, cogs: 0, purchaseCost: 0 });

  for (const order of active) {
    const month = (order.createdAt as string)?.slice(0, 7);
    if (!month || !monthMap.has(month)) continue;
    const cur = monthMap.get(month)!;
    cur.orders++;
    cur.revenue += orderRevenue(order);
    cur.cogs += orderCOGS(order, productMap);
  }

  for (const purchase of purchases) {
    const month = purchase.date.slice(0, 7);
    if (monthMap.has(month)) monthMap.get(month)!.purchaseCost += purchase.totalCost;
  }

  return months.map(m => {
    const d = monthMap.get(m.key)!;
    const profit = d.revenue - d.cogs;
    const profitMargin = d.revenue > 0 ? (profit / d.revenue) * 100 : 0;
    return {
      month: m.key, label: m.label, orders: d.orders,
      revenue: Math.round(d.revenue), cogs: Math.round(d.cogs),
      profit: Math.round(profit), profitMargin: parseFloat(profitMargin.toFixed(1)),
      purchaseCost: Math.round(d.purchaseCost),
    };
  });
}

// ─── Cash flow — income vs expense ────────────────────────────────────────────

/**
 * Cash flow is only meaningful from this month on. Everything already in stock
 * when the shop moved onto this app was entered as purchases dated June 2026,
 * so that month reads as a huge loss that never happened. Months before this
 * are left out of the view rather than shown.
 */
export const CASH_FLOW_START_MONTH = '2026-07';

export interface CashFlowMonth {
  month: string;        // YYYY-MM
  label: string;        // "Jun 25"
  income: number;       // cash actually received, from settlements
  purchaseCost: number; // stock bought from suppliers
  expenses: number;     // currently purchaseCost alone
  net: number;          // income - expenses
}

/**
 * Money in vs money out per calendar month, on a cash basis.
 *
 * Income is taken from Settlement records rather than from orders, because a
 * settlement is the moment money actually arrives and carries the date it
 * arrived on:
 *
 * - A courier invoice settlement is the courier remitting COD. Its
 *   `totalAmount` is what they actually paid over, already net of their
 *   shipping charges, so the fee is never added as a separate expense — it has
 *   been deducted before the money reached us. The per-order breakdown lives
 *   on the Settlements page once an invoice is reconciled.
 * - Cash and bank settlements are created by adminRecordPayment when a payment
 *   is recorded against an order, so direct payments are counted the same way.
 *
 * An order marked paid is therefore NOT income on its own — the matching
 * settlement is. That also keeps a courier-invoice payment from being counted
 * twice, since adminRecordPayment deliberately creates no settlement for one.
 *
 * Purchases land on their own date. Deliberately not profit: stock cost
 * appears when it was bought rather than when it was sold, so COGS plays no
 * part here. Use getMonthlyStats for margin.
 */
export async function getCashFlowStats(lookbackMonths = 12): Promise<CashFlowMonth[]> {
  const [purchases, settlements] = await Promise.all([
    adminGetAllPurchases(),
    adminGetAllSettlements(),
  ]);

  const now = new Date();
  const months: { key: string; label: string }[] = [];
  for (let i = lookbackMonths - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getFullYear(), now.getMonth() - i, 1));
    const key = d.toISOString().slice(0, 7);
    if (key < CASH_FLOW_START_MONTH) continue;
    months.push({ key, label: d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }) });
  }

  type Bucket = { income: number; purchaseCost: number };
  const monthMap = new Map<string, Bucket>();
  for (const m of months) monthMap.set(m.key, { income: 0, purchaseCost: 0 });

  // Drop an amount into the month it moved. Anything dated outside the
  // lookback window is simply not part of this view.
  function add(date: string | undefined, field: keyof Bucket, amount: number): void {
    if (!date || !amount) return;
    const bucket = monthMap.get(date.slice(0, 7));
    if (bucket) bucket[field] += amount;
  }

  for (const settlement of settlements) add(settlement.date, 'income', settlement.totalAmount);
  for (const purchase of purchases) add(purchase.date, 'purchaseCost', purchase.totalCost);

  return months.map(m => {
    const b = monthMap.get(m.key)!;
    return {
      month: m.key,
      label: m.label,
      income: Math.round(b.income),
      purchaseCost: Math.round(b.purchaseCost),
      expenses: Math.round(b.purchaseCost),
      net: Math.round(b.income - b.purchaseCost),
    };
  });
}

export async function getOrderProfitBreakdown(order: AdminOrder): Promise<OrderProfitBreakdown> {
  const products = await adminGetAllProducts();
  const productMap = new Map(products.map(p => [p.id, p]));

  const itemBreakdown = order.items.map(item => {
    const cogs = orderItemCOGS(item, productMap);
    const revenue = item.price * item.quantity;
    return {
      name: item.name, unit: item.unit, quantity: item.quantity,
      revenue: Math.round(revenue), cogs: Math.round(cogs), profit: Math.round(revenue - cogs),
    };
  });

  const packagingBreakdown = (order.packagingItems ?? []).map(item => {
    const cogs = orderItemCOGS(item, productMap);
    return { name: item.name, unit: item.unit, quantity: item.quantity, cogs: Math.round(cogs) };
  });

  const totalCOGS = [...itemBreakdown.map(i => i.cogs), ...packagingBreakdown.map(i => i.cogs)].reduce((s, v) => s + v, 0);
  const subtotal = Math.round(order.subtotal ?? order.items.reduce((s, i) => s + i.price * i.quantity, 0));
  const deliveryFee = Math.round(order.deliveryFee ?? 0);
  const actualShippingFee = order.courierInvoice?.actualShippingFee != null
    ? Math.round(order.courierInvoice.actualShippingFee)
    : undefined;
  const discount = Math.round(order.promoDiscount ?? 0);
  const effectiveShippingCost = actualShippingFee ?? deliveryFee;
  const productRevenue = order.total - effectiveShippingCost;
  const grossProfit = productRevenue - totalCOGS;
  const profitMargin = productRevenue > 0 ? (grossProfit / productRevenue) * 100 : 0;

  return {
    itemBreakdown, packagingBreakdown,
    subtotal, deliveryFee, actualShippingFee, discount,
    total: Math.round(order.total),
    totalCOGS,
    grossProfit: Math.round(grossProfit),
    profitMargin: parseFloat(profitMargin.toFixed(1)),
  };
}

// ─── Settlements ──────────────────────────────────────────────────────────────

export async function adminGetAllSettlements(): Promise<Settlement[]> {
  if (USE_MOCK) {
    const raw = JSON.parse(localStorage.getItem(SETTLEMENTS_KEY) ?? '[]') as Settlement[];
    return raw.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  const snap = await getDocs(query(collection(db, 'settlements'), orderBy('createdAt', 'desc')));
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as Settlement));
}

/**
 * Create the cash / bank settlement that mirrors a recorded payment.
 * Courier-invoice payments are skipped — those settlements are created up front
 * by adminCreateCourierInvoice and orders are assigned to them separately.
 * Returns the new settlement id, or undefined when no settlement applies.
 */
async function createPaymentSettlement(
  orderId: string,
  orderNumber: string | undefined,
  paymentInfo: PaymentInfo,
): Promise<string | undefined> {
  if (paymentInfo.method === 'courier_invoice') return undefined;

  const settlement: Omit<Settlement, 'id'> = {
    type: paymentInfo.method,
    reference: paymentInfo.reference,
    totalAmount: paymentInfo.amount,
    date: paymentInfo.date,
    orderIds: [orderId],
    ...(orderNumber && { orderNumbers: [orderNumber] }),
    ...(paymentInfo.notes && { notes: paymentInfo.notes }),
    createdAt: new Date().toISOString(),
  };

  if (USE_MOCK) {
    const id = `SP-${Date.now()}`;
    const existing = JSON.parse(localStorage.getItem(SETTLEMENTS_KEY) ?? '[]') as Settlement[];
    localStorage.setItem(SETTLEMENTS_KEY, JSON.stringify([{ ...settlement, id }, ...existing]));
    return id;
  }

  const ref = await addDoc(collection(db, 'settlements'), settlement);
  await updateDoc(ref, { id: ref.id });
  return ref.id;
}

/** Delete the settlement a payment created, if any. Safe to call when there is none. */
async function deletePaymentSettlement(settlementId: string | undefined): Promise<void> {
  if (!settlementId) return;

  if (USE_MOCK) {
    const list = JSON.parse(localStorage.getItem(SETTLEMENTS_KEY) ?? '[]') as Settlement[];
    localStorage.setItem(SETTLEMENTS_KEY, JSON.stringify(list.filter(s => s.id !== settlementId)));
    return;
  }
  await deleteDoc(doc(db, 'settlements', settlementId));
}

/** Read the settlement id stamped on an order's payment, for cleanup on unpay. */
async function getOrderSettlementId(orderId: string): Promise<string | undefined> {
  if (USE_MOCK) {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[];
    return orders.find(o => isOrder(o, orderId))?.paymentInfo?.settlementId;
  }
  const snap = await getDoc(doc(db, 'orders', orderId));
  return (snap.data()?.paymentInfo as PaymentInfo | undefined)?.settlementId;
}

/**
 * Record a cash / bank / courier payment against an order.
 * Cash and bank payments also create a matching Settlement so they show up on
 * the Settlements page — the settlement id is stamped back onto paymentInfo so
 * the settlement can be removed again if the order is later marked unpaid.
 */
export async function adminRecordPayment(
  orderId: string,
  paymentInfo: PaymentInfo,
  orderNumber?: string,
): Promise<void> {
  const settlementId = await createPaymentSettlement(orderId, orderNumber, paymentInfo);
  const stored: PaymentInfo = settlementId ? { ...paymentInfo, settlementId } : paymentInfo;

  if (USE_MOCK) {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[];
    localStorage.setItem(ORDERS_KEY, JSON.stringify(
      orders.map(o => isOrder(o, orderId) ? { ...o, paymentStatus: 'paid', paymentInfo: stored } : o)
    ));
    return;
  }
  await updateDoc(doc(db, 'orders', orderId), { paymentStatus: 'paid', paymentInfo: stored });
}

export async function adminMarkOrderUnpaid(orderId: string): Promise<void> {
  await deletePaymentSettlement(await getOrderSettlementId(orderId));

  if (USE_MOCK) {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[];
    localStorage.setItem(ORDERS_KEY, JSON.stringify(
      orders.map(o => {
        if (!isOrder(o, orderId)) return o;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { paymentStatus: _ps, paymentInfo: _pi, ...rest } = o;
        return rest as AdminOrder;
      })
    ));
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await updateDoc(doc(db, 'orders', orderId), { paymentStatus: deleteField(), paymentInfo: deleteField() } as any);
}

export async function adminSetPaymentStatus(orderId: string, status: 'unpaid' | 'paid' | 'partially_paid'): Promise<void> {
  // Clearing the payment also clears the settlement it created.
  if (status === 'unpaid') await deletePaymentSettlement(await getOrderSettlementId(orderId));

  if (USE_MOCK) {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[];
    localStorage.setItem(ORDERS_KEY, JSON.stringify(
      orders.map(o => {
        if (!isOrder(o, orderId)) return o;
        if (status !== 'unpaid') return { ...o, paymentStatus: status };
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { paymentStatus: _ps, paymentInfo: _pi, ...rest } = o;
        return rest as AdminOrder;
      })
    ));
    return;
  }
  if (status === 'unpaid') {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await updateDoc(doc(db, 'orders', orderId), { paymentStatus: deleteField(), paymentInfo: deleteField() } as any);
  } else {
    await updateDoc(doc(db, 'orders', orderId), { paymentStatus: status });
  }
}

/** Create a new courier invoice settlement (without linking orders — orders assigned separately). */
export async function adminCreateCourierInvoice(
  reference: string,
  date: string,
  totalAmount: number,
  courierName?: string,
  notes?: string,
): Promise<string> {
  const settlement: Omit<Settlement, 'id'> = {
    type: 'courier_invoice',
    reference,
    date,
    totalAmount,
    courierName,
    notes,
    isCompleted: false,
    createdAt: new Date().toISOString(),
  };

  if (USE_MOCK) {
    const id = `SI-${Date.now()}`;
    const existing = JSON.parse(localStorage.getItem(SETTLEMENTS_KEY) ?? '[]') as Settlement[];
    localStorage.setItem(SETTLEMENTS_KEY, JSON.stringify([{ ...settlement, id }, ...existing]));
    return id;
  }

  const ref = await addDoc(collection(db, 'settlements'), settlement);
  await updateDoc(ref, { id: ref.id });
  return ref.id;
}

/** Get all orders assigned to a specific courier invoice. */
export async function adminGetOrdersByInvoiceId(invoiceId: string): Promise<AdminOrder[]> {
  if (USE_MOCK) {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[];
    return orders.filter(o => o.courierInvoice?.invoiceId === invoiceId);
  }
  const snap = await getDocs(query(collection(db, 'orders'), where('courierInvoice.invoiceId', '==', invoiceId)));
  return snap.docs.map(d => {
    const data = d.data();
    return { id: d.id, ...data, createdAt: data.createdAt?.toDate?.()?.toISOString() ?? data.createdAt } as AdminOrder;
  });
}

/** Assign an order to a courier invoice with the actual shipping fee charged by courier. */
export async function adminAssignOrderToInvoice(
  orderId: string,
  assignment: CourierAssignment,
): Promise<void> {
  if (USE_MOCK) {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[];
    localStorage.setItem(ORDERS_KEY, JSON.stringify(
      orders.map(o => isOrder(o, orderId) ? { ...o, courierInvoice: assignment } : o)
    ));
    return;
  }
  await updateDoc(doc(db, 'orders', orderId), { courierInvoice: assignment });
}

/** Remove courier invoice assignment from an order. */
export async function adminUnassignOrderFromInvoice(orderId: string): Promise<void> {
  if (USE_MOCK) {
    const orders = JSON.parse(localStorage.getItem(ORDERS_KEY) ?? '[]') as AdminOrder[];
    localStorage.setItem(ORDERS_KEY, JSON.stringify(
      orders.map(o => {
        if (!isOrder(o, orderId)) return o;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { courierInvoice: _ci, ...rest } = o;
        return rest as AdminOrder;
      })
    ));
    return;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await updateDoc(doc(db, 'orders', orderId), { courierInvoice: deleteField() } as any);
}

/** Toggle completion status of a courier invoice. */
export async function adminMarkInvoiceCompleted(invoiceId: string, isCompleted: boolean): Promise<void> {
  if (USE_MOCK) {
    const list = JSON.parse(localStorage.getItem(SETTLEMENTS_KEY) ?? '[]') as Settlement[];
    localStorage.setItem(SETTLEMENTS_KEY, JSON.stringify(
      list.map(s => s.id === invoiceId ? { ...s, isCompleted } : s)
    ));
    return;
  }
  await updateDoc(doc(db, 'settlements', invoiceId), { isCompleted });
}

/** Get all open (not completed) courier invoices — used for assigning orders. */
export async function adminGetOpenCourierInvoices(): Promise<Settlement[]> {
  if (USE_MOCK) {
    const list = JSON.parse(localStorage.getItem(SETTLEMENTS_KEY) ?? '[]') as Settlement[];
    return list.filter(s => s.type === 'courier_invoice' && !s.isCompleted);
  }
  const snap = await getDocs(query(
    collection(db, 'settlements'),
    where('type', '==', 'courier_invoice'),
    where('isCompleted', '==', false),
    orderBy('date', 'desc'),
  ));
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as Settlement));
}

/** Update invoice received amount. */
export async function adminUpdateInvoiceAmount(invoiceId: string, totalAmount: number): Promise<void> {
  if (USE_MOCK) {
    const list = JSON.parse(localStorage.getItem(SETTLEMENTS_KEY) ?? '[]') as Settlement[];
    localStorage.setItem(SETTLEMENTS_KEY, JSON.stringify(
      list.map(s => s.id === invoiceId ? { ...s, totalAmount } : s)
    ));
    return;
  }
  await updateDoc(doc(db, 'settlements', invoiceId), { totalAmount });
}
