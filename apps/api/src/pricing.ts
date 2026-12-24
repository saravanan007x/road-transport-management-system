// Exact fixed-point decimal arithmetic (scale 10^4 internally, half-up rounding to 2 decimals for currency)
const SCALE = 10000n;

export type DecimalInput = string | number | { toString(): string } | null | undefined;

export function toMicros(value: DecimalInput): bigint {
  if (value === null || value === undefined) return 0n;
  const raw = String(value).trim();
  if (!raw) return 0n;
  const neg = raw.startsWith('-');
  const clean = neg ? raw.slice(1) : raw;
  if (!/^\d+(\.\d+)?$/.test(clean)) throw new Error(`Invalid decimal value: ${raw}`);
  const [intPart, fracPart = ''] = clean.split('.');
  const padded = (fracPart + '0000').slice(0, 4);
  const extra = fracPart.length > 4 ? Number(fracPart[4]) : 0;
  let micros = BigInt(intPart) * SCALE + BigInt(padded);
  if (extra >= 5) micros += 1n;
  return neg ? -micros : micros;
}

export function roundMicrosTo2(micros: bigint): bigint {
  // Round from 4 decimal places to 2 decimal places (returns scaled by 100, i.e. paise)
  const neg = micros < 0n;
  const abs = neg ? -micros : micros;
  const q = abs / 100n;
  const r = abs % 100n;
  const rounded = r >= 50n ? q + 1n : q;
  return neg ? -rounded : rounded;
}

export function formatMoney(micros: bigint): string {
  const paise = roundMicrosTo2(micros);
  const neg = paise < 0n;
  const abs = neg ? -paise : paise;
  const intPart = abs / 100n;
  const fracPart = String(abs % 100n).padStart(2, '0');
  return `${neg ? '-' : ''}${intPart}.${fracPart}`;
}

export function formatWeight(micros: bigint): string {
  const neg = micros < 0n;
  const abs = neg ? -micros : micros;
  const q = abs / 10n;
  const r = abs % 10n;
  const rounded = r >= 5n ? q + 1n : q;
  const intPart = rounded / 1000n;
  const fracPart = String(rounded % 1000n).padStart(3, '0');
  return `${neg ? '-' : ''}${intPart}.${fracPart}`;
}

export function mulMicros(a: bigint, b: bigint): bigint {
  const prod = a * b;
  const neg = prod < 0n;
  const abs = neg ? -prod : prod;
  const q = abs / SCALE;
  const r = abs % SCALE;
  const rounded = r >= SCALE / 2n ? q + 1n : q;
  return neg ? -rounded : rounded;
}

export function divMicros(a: bigint, b: bigint): bigint {
  if (b === 0n) return 0n;
  const scaled = a * SCALE;
  const neg = (scaled < 0n) !== (b < 0n);
  const absNum = scaled < 0n ? -scaled : scaled;
  const absDen = b < 0n ? -b : b;
  const q = absNum / absDen;
  const r = absNum % absDen;
  const rounded = r * 2n >= absDen ? q + 1n : q;
  return neg ? -rounded : rounded;
}

export function pctOf(amountMicros: bigint, pctMicros: bigint): bigint {
  return divMicros(mulMicros(amountMicros, pctMicros), 100n * SCALE);
}

export type RateRuleInput = {
  ruleType: string;
  minValue: DecimalInput;
  maxValue?: DecimalInput;
  rate: DecimalInput;
  isFlat?: boolean;
  chargeName?: string | null;
  sortOrder?: number;
};

export type OtherChargeInput = {
  name: string;
  amount: DecimalInput;
  isTaxable?: boolean;
};

export type RateCardInput = {
  pricingMethod: string;
  baseRate: DecimalInput;
  minimumFreight?: DecimalInput;
  minimumChargeableWeight?: DecimalInput;
  additionalStopCharge?: DecimalInput;
  loadingCharge?: DecimalInput;
  unloadingCharge?: DecimalInput;
  detentionChargePerDay?: DecimalInput;
  fuelSurchargePct?: DecimalInput;
  tollCharge?: DecimalInput;
  handlingCharge?: DecimalInput;
  discountPct?: DecimalInput;
  otherCharges?: OtherChargeInput[] | unknown;
  rules?: RateRuleInput[];
};

export type CalculationInput = {
  distanceKm?: DecimalInput;
  actualWeightKg?: DecimalInput;
  chargeableWeightKg?: DecimalInput;
  packageCount?: number;
  stopsCount?: number;
  detentionDays?: number;
  taxRatePct?: DecimalInput;
  overrideBaseFreight?: DecimalInput;
  overrideDiscountAmount?: DecimalInput;
  extraCharges?: OtherChargeInput[];
};

export type ChargeLine = {
  code: string;
  description: string;
  amount: string;
  isTaxable: boolean;
};

export type FreightCalculationResult = {
  effectiveChargeableWeightKg: string;
  baseFreight: string;
  additionalChargesTotal: string;
  discountAmount: string;
  taxableAmount: string;
  taxRatePct: string;
  taxAmount: string;
  totalAmount: string;
  minimumApplied: boolean;
  charges: ChargeLine[];
};

function findMatchingSlab(rules: RateRuleInput[], ruleType: string, metricMicros: bigint): RateRuleInput | undefined {
  const matching = rules
    .filter(r => r.ruleType === ruleType)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || Number(toMicros(a.minValue) - toMicros(b.minValue)));
  for (const r of matching) {
    const min = toMicros(r.minValue);
    const max = r.maxValue !== null && r.maxValue !== undefined && String(r.maxValue) !== '' ? toMicros(r.maxValue) : null;
    if (metricMicros >= min && (max === null || metricMicros <= max)) return r;
  }
  return matching.length ? matching[matching.length - 1] : undefined;
}

export function calculateFreight(card: RateCardInput, input: CalculationInput): FreightCalculationResult {
  const actualW = toMicros(input.actualWeightKg);
  const inputChgW = toMicros(input.chargeableWeightKg);
  const minChgW = toMicros(card.minimumChargeableWeight);
  let effectiveWeight = inputChgW > actualW ? inputChgW : actualW;
  if (minChgW > effectiveWeight) effectiveWeight = minChgW;

  const distance = toMicros(input.distanceKm);
  const packages = BigInt(Math.max(0, Math.floor(input.packageCount || 0))) * SCALE;
  const baseRate = toMicros(card.baseRate);
  const rules = card.rules || [];

  let baseFreight = 0n;
  if (input.overrideBaseFreight !== undefined && input.overrideBaseFreight !== null && String(input.overrideBaseFreight) !== '') {
    baseFreight = toMicros(input.overrideBaseFreight);
  } else {
    switch (card.pricingMethod) {
      case 'FIXED_TRIP':
      case 'VEHICLE_BASED':
        baseFreight = baseRate;
        break;
      case 'PER_KM':
        baseFreight = mulMicros(distance, baseRate);
        break;
      case 'PER_KG':
        baseFreight = mulMicros(effectiveWeight, baseRate);
        break;
      case 'PER_TONNE': {
        const tonnes = divMicros(effectiveWeight, 1000n * SCALE);
        baseFreight = mulMicros(tonnes, baseRate);
        break;
      }
      case 'PER_PACKAGE':
        baseFreight = mulMicros(packages, baseRate);
        break;
      case 'DISTANCE_SLAB': {
        const slab = findMatchingSlab(rules, 'DISTANCE_SLAB', distance);
        if (slab) {
          const slabRate = toMicros(slab.rate);
          baseFreight = slab.isFlat ? slabRate : mulMicros(distance, slabRate);
        } else {
          baseFreight = mulMicros(distance, baseRate);
        }
        break;
      }
      case 'WEIGHT_SLAB': {
        const slab = findMatchingSlab(rules, 'WEIGHT_SLAB', effectiveWeight);
        if (slab) {
          const slabRate = toMicros(slab.rate);
          baseFreight = slab.isFlat ? slabRate : mulMicros(effectiveWeight, slabRate);
        } else {
          baseFreight = mulMicros(effectiveWeight, baseRate);
        }
        break;
      }
      default:
        throw new Error(`Unsupported pricing method: ${card.pricingMethod}`);
    }
  }

  const minFreight = toMicros(card.minimumFreight);
  let minimumApplied = false;
  if (minFreight > 0n && baseFreight < minFreight && (input.overrideBaseFreight === undefined || input.overrideBaseFreight === null)) {
    baseFreight = minFreight;
    minimumApplied = true;
  }

  const charges: ChargeLine[] = [];
  let additionalTotal = 0n;

  const pushCharge = (code: string, description: string, amountMicros: bigint, isTaxable = true) => {
    if (amountMicros === 0n) return;
    additionalTotal += amountMicros;
    charges.push({ code, description, amount: formatMoney(amountMicros), isTaxable });
  };

  const stops = BigInt(Math.max(0, Math.floor(input.stopsCount || 0)));
  if (stops > 0n) pushCharge('ADDITIONAL_STOP', `Additional stops (${stops})`, toMicros(card.additionalStopCharge) * stops);
  pushCharge('LOADING', 'Loading charges', toMicros(card.loadingCharge));
  pushCharge('UNLOADING', 'Unloading charges', toMicros(card.unloadingCharge));

  const detentionDays = BigInt(Math.max(0, Math.floor(input.detentionDays || 0)));
  if (detentionDays > 0n) pushCharge('DETENTION', `Detention (${detentionDays} days)`, toMicros(card.detentionChargePerDay) * detentionDays);

  const fuelPct = toMicros(card.fuelSurchargePct);
  if (fuelPct > 0n) pushCharge('FUEL_SURCHARGE', `Fuel surcharge (${formatMoney(fuelPct)}%)`, pctOf(baseFreight, fuelPct));

  pushCharge('TOLL', 'Toll charges', toMicros(card.tollCharge));
  pushCharge('HANDLING', 'Handling charges', toMicros(card.handlingCharge));

  const cardOther = Array.isArray(card.otherCharges) ? (card.otherCharges as OtherChargeInput[]) : [];
  for (const ch of [...cardOther, ...(input.extraCharges || [])]) {
    if (!ch || !ch.name) continue;
    pushCharge('OTHER', ch.name, toMicros(ch.amount), ch.isTaxable !== false);
  }

  const grossSubtotal = baseFreight + additionalTotal;
  let discount = 0n;
  if (input.overrideDiscountAmount !== undefined && input.overrideDiscountAmount !== null && String(input.overrideDiscountAmount) !== '') {
    discount = toMicros(input.overrideDiscountAmount);
  } else {
    const discPct = toMicros(card.discountPct);
    if (discPct > 0n) discount = pctOf(grossSubtotal, discPct);
  }
  if (discount > grossSubtotal) discount = grossSubtotal;

  const taxableAmount = grossSubtotal - discount;
  const taxRatePct = toMicros(input.taxRatePct);
  const taxAmount = taxRatePct > 0n ? pctOf(taxableAmount, taxRatePct) : 0n;
  const totalAmount = taxableAmount + taxAmount;

  return {
    effectiveChargeableWeightKg: formatWeight(effectiveWeight),
    baseFreight: formatMoney(baseFreight),
    additionalChargesTotal: formatMoney(additionalTotal),
    discountAmount: formatMoney(discount),
    taxableAmount: formatMoney(taxableAmount),
    taxRatePct: formatMoney(taxRatePct),
    taxAmount: formatMoney(taxAmount),
    totalAmount: formatMoney(totalAmount),
    minimumApplied,
    charges
  };
}

export function calculateMargin(revenue: DecimalInput, transporterCost: DecimalInput, directExpenses: DecimalInput) {
  const rev = toMicros(revenue);
  const cost = toMicros(transporterCost);
  const exp = toMicros(directExpenses);
  const grossProfit = rev - cost - exp;
  const marginPct = rev > 0n ? divMicros(grossProfit * 100n, rev) : 0n;
  return {
    estimatedGrossProfit: formatMoney(grossProfit),
    estimatedMarginPct: formatMoney(marginPct)
  };
}

export function rangesOverlap(aStart: Date, aEnd: Date | null, bStart: Date, bEnd: Date | null): boolean {
  const aE = aEnd ? aEnd.getTime() : Number.POSITIVE_INFINITY;
  const bE = bEnd ? bEnd.getTime() : Number.POSITIVE_INFINITY;
  return aStart.getTime() <= bE && bStart.getTime() <= aE;
}
