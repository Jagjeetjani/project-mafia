// @ts-check
/**
 * Centralized Pricing, Invoice & Profit Calculation Engine
 *
 * Commercial Pricing Model (No GST registration):
 *   1. Selling Unit Price = ROUND(Wholesale Unit Cost × 1.25) to nearest whole rupee
 *   2. Line Total = Qty × Selling Unit Price − Item Discount (in integer paise)
 *   3. Subtotal = SUM(Line Totals)
 *   4. Order Discount = MIN(Subtotal, configured discount) (never produces negative payable total)
 *   5. Delivery Rule: If (Subtotal − Order Discount) > 0 and < Threshold (default ₹700), add Delivery Fee (default ₹50)
 *   6. Grand Total = ROUND(Subtotal − Order Discount + Delivery Fee) to nearest whole rupee (with Round Off)
 *   7. Gross Profit (Products) = Subtotal − Total Wholesale Cost (Selling Revenue − Wholesale Cost)
 *   8. Final Net Profit = Gross Profit − Order Discount − Logistics Expense + Delivery Fee Charged + Round Off
 */

import { getLocalDateString, round2 } from './utils.js';

/**
 * Convert a finite rupee amount to integer paise (1/100 rupee) to prevent binary float drift.
 * @param {number} amount
 * @returns {number}
 */
export function toPaise(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Math.sign(num) * 1e-9) * 100);
}

/**
 * Convert integer paise back to exact 2-decimal rupee value.
 * @param {number} paise
 * @returns {number}
 */
export function fromPaise(paise) {
  return Math.round(Number(paise) || 0) / 100;
}

/**
 * Standard half-up nearest whole rupee rounding for non-negative amounts using integer scaling.
 * Avoids IEEE-754 float boundary drift (e.g. 999 × 1.25 = 1248.75 → 1249; 999.50 × 1.25 = 1249.375 → 1249).
 * @param {number} amount
 * @returns {number}
 */
export function roundNearestRupee(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const tenThousandths = Math.round((num + 1e-9) * 10000);
  return Math.floor((tenThousandths + 5000) / 10000);
}

/**
 * Calculate customer selling unit price using fixed 25% markup over wholesale cost,
 * rounded half-up to the nearest whole rupee.
 * @param {number | string | null | undefined} wholesaleUnitCost
 * @returns {number}
 */
export function calculateSellingUnitPrice(wholesaleUnitCost) {
  if (wholesaleUnitCost === undefined || wholesaleUnitCost === null || wholesaleUnitCost === '') {
    return 0;
  }
  const cost = Number(wholesaleUnitCost);
  if (!Number.isFinite(cost) || cost < 0) {
    throw new Error('Wholesale cost must be a finite non-negative number');
  }
  if (cost === 0) return 0;
  const costPaise = toPaise(cost);
  return Math.floor((costPaise * 125 + 5000) / 10000);
}

/**
 * @deprecated Legacy GST rate helper retained solely for displaying archived pre-v1.1 historical GST invoices.
 * Never used in new pricing, quotations, or invoices.
 * @param {number | string | null | undefined} rawRate
 * @param {number} [fallback=0.18]
 * @returns {number}
 */
export function normalizeGstRate(rawRate, fallback = 0.18) {
  if (rawRate === undefined || rawRate === null || rawRate === '') return fallback;
  const parsed = typeof rawRate === 'number'
    ? rawRate
    : parseFloat(String(rawRate).replace(/%/g, '').trim());
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  if (parsed > 1) {
    const asDecimal = parsed / 100;
    return asDecimal <= 1 ? parseFloat(asDecimal.toFixed(4)) : fallback;
  }
  return parseFloat(parsed.toFixed(4));
}

/**
 * Resolve and strictly validate invoice line item quantities, wholesale costs, and manual rates.
 * Rejects invalid negative/NaN wholesale costs, manual prices, and quantities <= 0 or NaN.
 * Distinguishes between an omitted/null/empty manual selling price and an explicit ₹0 override.
 * @param {Array<Record<string, any>>} items
 * @returns {Array<{ item: Record<string, any>, name: string, qty: number, wholesaleUnitCost: number, manualSellingPrice: number, hasManualSellingPrice: boolean, flatDisc: number, pctDisc: number }>}
 */
export function validateInvoiceItems(items = []) {
  const safeItems = Array.isArray(items) ? items : [];
  /** @type {Array<{ item: Record<string, any>, name: string, qty: number, wholesaleUnitCost: number, manualSellingPrice: number, hasManualSellingPrice: boolean, flatDisc: number, pctDisc: number }>} */
  const validated = [];

  for (const rawItem of safeItems) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = /** @type {Record<string, any>} */ (rawItem);
    const name = String(item.name || item.description || 'Component').trim() || 'Component';

    const rawQtyVal = item.quantity !== undefined ? item.quantity : item.qty;
    let qty = 1;
    if (rawQtyVal !== undefined && rawQtyVal !== null && String(rawQtyVal).trim() !== '') {
      const parsedQty = Number(rawQtyVal);
      if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
        throw new Error(`Invalid quantity for "${name}": must be greater than 0`);
      }
      qty = parsedQty;
    }

    const rawWholesaleVal = item.wholesale_unit_cost !== undefined ? item.wholesale_unit_cost : item.wholesaleCost;
    let wholesaleUnitCost = 0;
    if (rawWholesaleVal !== undefined && rawWholesaleVal !== null && String(rawWholesaleVal).trim() !== '') {
      const parsedWholesale = Number(rawWholesaleVal);
      if (!Number.isFinite(parsedWholesale) || parsedWholesale < 0) {
        throw new Error(`Invalid wholesale cost for "${name}": must be 0 or greater`);
      }
      wholesaleUnitCost = fromPaise(toPaise(parsedWholesale));
    }

    const rawManualVal = item.selling_unit_price !== undefined
      ? item.selling_unit_price
      : (item.unit_price !== undefined
          ? item.unit_price
          : (item.unit_price_excl_tax !== undefined ? item.unit_price_excl_tax : item.unitPriceExclTax));
    let manualSellingPrice = 0;
    let hasManualSellingPrice = false;
    if (rawManualVal !== undefined && rawManualVal !== null && String(rawManualVal).trim() !== '') {
      const parsedManual = Number(rawManualVal);
      if (!Number.isFinite(parsedManual) || parsedManual < 0) {
        throw new Error(`Invalid selling price for "${name}": must be 0 or greater`);
      }
      hasManualSellingPrice = true;
      manualSellingPrice = parsedManual > 0 ? fromPaise(toPaise(parsedManual)) : 0;
    }

    const parsedFlatDisc = Number(item.discount ?? 0);
    const parsedPctDisc = Number(item.discount_pct ?? 0);
    const flatDisc = Number.isFinite(parsedFlatDisc) && parsedFlatDisc > 0 ? fromPaise(toPaise(parsedFlatDisc)) : 0;
    const pctDisc = Number.isFinite(parsedPctDisc) ? Math.max(0, Math.min(100, parsedPctDisc)) : 0;

    validated.push({ item, name, qty, wholesaleUnitCost, manualSellingPrice, hasManualSellingPrice, flatDisc, pctDisc });
  }

  return validated;
}

export function calculateInvoice(items = [], deliveryParams = {}, metadata = {}) {
  const safeDelivery = /** @type {Record<string, any>} */ ((deliveryParams && typeof deliveryParams === 'object') ? deliveryParams : {});
  const safeMeta = /** @type {Record<string, any>} */ ((metadata && typeof metadata === 'object') ? metadata : {});

  const validatedItems = validateInvoiceItems(Array.isArray(items) ? items : []);

  const parsedDiscount = parseFloat(safeDelivery.discount !== undefined ? safeDelivery.discount : (safeMeta.discount || 0));
  const rawDiscountPaise = Number.isFinite(parsedDiscount) && parsedDiscount > 0 ? toPaise(parsedDiscount) : 0;
  const parsedPaidDel = parseFloat(safeDelivery.paidDeliveryFee);
  const parsedPackMisc = parseFloat(safeDelivery.packagingMisc);
  const parsedCustFee = parseFloat(safeDelivery.customerDeliveryFeeAmount !== undefined ? safeDelivery.customerDeliveryFeeAmount : 50);
  const parsedThreshold = parseFloat(safeDelivery.deliveryThreshold !== undefined ? safeDelivery.deliveryThreshold : 700);

  const delivery = {
    deliveryService: safeDelivery.deliveryService || "Direct Handover / Self Pickup",
    paidDeliveryFee: Number.isFinite(parsedPaidDel) && parsedPaidDel > 0 ? fromPaise(toPaise(parsedPaidDel)) : 0,
    packagingMisc: Number.isFinite(parsedPackMisc) && parsedPackMisc > 0 ? fromPaise(toPaise(parsedPackMisc)) : 0,
    customerDeliveryFeeAmount: Number.isFinite(parsedCustFee) ? Math.max(0, fromPaise(toPaise(parsedCustFee))) : 50,
    deliveryThreshold: Number.isFinite(parsedThreshold) ? Math.max(0, fromPaise(toPaise(parsedThreshold))) : 700,
    discount: fromPaise(rawDiscountPaise)
  };

  let subtotalPaise = 0;
  let totalWholesalePaise = 0;
  let totalGrossProfitPaise = 0;
  const calculatedItems = [];

  for (const entry of validatedItems) {
    const { item, name, qty, wholesaleUnitCost, manualSellingPrice, hasManualSellingPrice, flatDisc, pctDisc } = entry;

    // 1. Resolve selling unit price: manual override (including explicit ₹0, unless autoPrice requested) OR 25% markup rounded to whole rupee
    const sellingUnitPrice = (!item.autoPrice && hasManualSellingPrice)
      ? manualSellingPrice
      : calculateSellingUnitPrice(wholesaleUnitCost);

    const sellingPaise = toPaise(sellingUnitPrice);
    const wholesalePaise = toPaise(wholesaleUnitCost);

    // 2. Line total & optional per-item discount in integer paise
    const grossLinePaise = Math.round(sellingPaise * qty);
    const flatDiscPaise = toPaise(flatDisc);
    const pctDiscPaise = Math.round((grossLinePaise * pctDisc) / 100);
    const itemDiscountPaise = Math.min(grossLinePaise, flatDiscPaise + pctDiscPaise);
    const lineTotalPaise = Math.max(0, grossLinePaise - itemDiscountPaise);

    // 3. Wholesale cost and gross profit = Selling Revenue - Wholesale Cost
    const wholesaleTotalPaise = Math.round(wholesalePaise * qty);
    const grossProfitPaise = lineTotalPaise - wholesaleTotalPaise;

    const lineTotal = fromPaise(lineTotalPaise);
    const wholesaleTotal = fromPaise(wholesaleTotalPaise);
    const grossProfit = fromPaise(grossProfitPaise);

    const marginOnWholesale = wholesaleTotalPaise > 0
      ? round2((grossProfitPaise / wholesaleTotalPaise) * 100)
      : 0;
    const marginOnSelling = lineTotalPaise > 0
      ? round2((grossProfitPaise / lineTotalPaise) * 100)
      : 0;

    subtotalPaise += lineTotalPaise;
    totalWholesalePaise += wholesaleTotalPaise;
    totalGrossProfitPaise += grossProfitPaise;

    calculatedItems.push({
      name,
      quantity: qty,
      wholesale_unit_cost: wholesaleUnitCost,
      selling_unit_price: sellingUnitPrice,
      unit_price: sellingUnitPrice,
      discount: fromPaise(itemDiscountPaise),
      line_total: lineTotal,
      wholesale_total: wholesaleTotal,
      gross_profit: grossProfit,
      net_margin_pct: marginOnWholesale,
      net_margin_on_selling_pct: marginOnSelling
    });
  }

  const subtotal = fromPaise(subtotalPaise);
  const appliedDiscountPaise = Math.min(subtotalPaise, rawDiscountPaise);
  const appliedDiscount = fromPaise(appliedDiscountPaise);
  const productBillPaise = Math.max(0, subtotalPaise - appliedDiscountPaise);
  const productBill = fromPaise(productBillPaise);

  const thresholdPaise = toPaise(delivery.deliveryThreshold);
  const customerDeliveryFeePaise = toPaise(delivery.customerDeliveryFeeAmount);
  const deliveryFeePaise = (productBillPaise > 0 && productBillPaise < thresholdPaise)
    ? customerDeliveryFeePaise
    : 0;
  const deliveryFeeCharged = fromPaise(deliveryFeePaise);

  const preRoundTotalPaise = productBillPaise + deliveryFeePaise;
  // Half-up nearest whole rupee directly in integer paise (avoids float intermediate rounding / double rounding)
  const grandTotal = preRoundTotalPaise > 0
    ? Math.floor((preRoundTotalPaise + 50) / 100)
    : 0;
  const grandTotalPaise = grandTotal * 100;
  const roundOffPaise = grandTotalPaise - preRoundTotalPaise;
  const roundOff = fromPaise(roundOffPaise);

  const totalWholesaleCost = fromPaise(totalWholesalePaise);
  const grossProfitFromProducts = fromPaise(totalGrossProfitPaise);
  const deliveryExpensePaise = toPaise(delivery.paidDeliveryFee) + toPaise(delivery.packagingMisc);
  const deliveryExpense = fromPaise(deliveryExpensePaise);
  // Reflect customer round_off adjustment so final_net_profit reconciles exactly with grand_total - wholesale - expenses
  const finalNetProfitPaise =
    totalGrossProfitPaise - appliedDiscountPaise - deliveryExpensePaise + deliveryFeePaise + roundOffPaise;
  const finalNetProfit = fromPaise(finalNetProfitPaise);

  const finalNetMarginOnWholesalePct = totalWholesalePaise > 0
    ? round2((finalNetProfitPaise / totalWholesalePaise) * 100)
    : 0;

  const finalNetMarginOnRevenuePct = grandTotalPaise > 0
    ? round2((finalNetProfitPaise / grandTotalPaise) * 100)
    : 0;

  return {
    pricingModel: 'no_gst_v2',
    items: calculatedItems,
    customer: {
      subtotal,
      discount: appliedDiscount,
      delivery_fee: deliveryFeeCharged,
      is_free_delivery: deliveryFeePaise === 0 && productBillPaise >= thresholdPaise,
      product_bill: productBill,
      round_off: roundOff,
      grand_total: grandTotal
    },
    internal: {
      total_wholesale_cost: totalWholesaleCost,
      gross_profit_products: grossProfitFromProducts,
      delivery_expense: deliveryExpense,
      delivery_fee_charged: deliveryFeeCharged,
      final_net_profit: finalNetProfit,
      final_net_margin_on_wholesale_pct: finalNetMarginOnWholesalePct,
      final_net_margin_on_revenue_pct: finalNetMarginOnRevenuePct
    },
    delivery: {
      ...delivery,
      discount: appliedDiscount
    },
    metadata: {
      customer_name: safeMeta.customer_name || safeMeta.customerName || "Customer",
      phone: safeMeta.phone || safeMeta.customerPhone || "N/A",
      delivery_address: safeMeta.delivery_address || safeMeta.customerAddress || "N/A",
      order_notes: safeMeta.order_notes || safeMeta.notes || "",
      invoice_no: safeMeta.invoice_no || safeMeta.invoiceNumber || generateDefaultInvoiceNo(),
      invoice_date: safeMeta.invoice_date || safeMeta.date || getLocalDateString(),
      order_type: safeMeta.order_type || safeMeta.orderType || "Component Order",
      payment_status: safeMeta.payment_status || safeMeta.paymentStatus || "Pending",
      component_order_id: safeMeta.component_order_id !== undefined ? safeMeta.component_order_id : null
    }
  };
}

export function generateDefaultInvoiceNo() {
  const date = new Date();
  const year = date.getFullYear().toString().slice(-2);
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const random = Math.floor(1000 + Math.random() * 9000);
  return `INV-${year}${month}-${random}`;
}

/**
 * Convert number to Indian currency words
 */
export function numberToWords(num) {
  const a = ['', 'One ', 'Two ', 'Three ', 'Four ', 'Five ', 'Six ', 'Seven ', 'Eight ', 'Nine ', 'Ten ', 'Eleven ', 'Twelve ', 'Thirteen ', 'Fourteen ', 'Fifteen ', 'Sixteen ', 'Seventeen ', 'Eighteen ', 'Nineteen '];
  const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const n = Math.floor(Math.abs(num));
  if (n === 0) return 'Zero Rupees Only';

  function convertSection(val) {
    let str = '';
    if (val > 99) {
      str += a[Math.floor(val / 100)] + 'Hundred ';
      val %= 100;
    }
    if (val > 19) {
      str += b[Math.floor(val / 10)] + ' ' + a[val % 10];
    } else if (val > 0) {
      str += a[val];
    }
    return str;
  }

  let str = '';
  const crore = Math.floor(n / 10000000);
  let remainder = n % 10000000;
  const lakh = Math.floor(remainder / 100000);
  remainder %= 100000;
  const thousand = Math.floor(remainder / 1000);
  remainder %= 1000;

  if (crore > 0) str += convertSection(crore) + 'Crore ';
  if (lakh > 0) str += convertSection(lakh) + 'Lakh ';
  if (thousand > 0) str += convertSection(thousand) + 'Thousand ';
  if (remainder > 0) str += convertSection(remainder);

  return str.trim() + ' Rupees Only';
}
