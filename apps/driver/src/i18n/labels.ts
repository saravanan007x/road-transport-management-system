import { LanguageCode } from './translations';

/** Tamil names for the codes the server uses. English is derived from the code itself. */
const TAMIL: Record<string, string> = {
  // Trip, delivery and document status
  DRAFT: 'வரைவு', PLANNED: 'திட்டமிடப்பட்டது', VEHICLE_ALLOCATED: 'வாகனம் ஒதுக்கப்பட்டது', LOADING: 'ஏற்றப்படுகிறது', READY_FOR_DISPATCH: 'புறப்படத் தயார்',
  DISPATCHED: 'அனுப்பப்பட்டது', IN_TRANSIT: 'பயணத்தில்', AT_STOP: 'நிறுத்தத்தில்', OUT_FOR_DELIVERY: 'டெலிவரிக்குச் செல்கிறது', ON_HOLD: 'நிறுத்திவைப்பு', COMPLETED: 'முடிந்தது', CANCELLED: 'ரத்து',
  PENDING: 'நிலுவை', SUBMITTED: 'சமர்ப்பிக்கப்பட்டது', RESUBMITTED: 'மீண்டும் சமர்ப்பிக்கப்பட்டது', APPROVED: 'அங்கீகரிக்கப்பட்டது', REJECTED: 'நிராகரிக்கப்பட்டது', VERIFIED: 'சரிபார்க்கப்பட்டது',
  PENDING_UPLOAD: 'பதிவேற்ற வேண்டும்', PENDING_VERIFICATION: 'சரிபார்ப்பு நிலுவை', REQUESTED: 'கோரப்பட்டது', DISBURSED: 'வழங்கப்பட்டது', SETTLED: 'தீர்க்கப்பட்டது', OPEN: 'திறந்த நிலை', RESOLVED: 'தீர்க்கப்பட்டது', REPORTED: 'புகாரளிக்கப்பட்டது',
  QUARANTINED: 'தடுத்து வைக்கப்பட்டது',
  // Sync status
  WAITING_TO_SYNC: 'அனுப்பக் காத்திருக்கிறது', SENT: 'அனுப்பப்பட்டது', REFUSED_BY_OFFICE: 'அலுவலகம் ஏற்கவில்லை', SYNCED: 'ஒத்திசைக்கப்பட்டது',
  TRIP_ACKNOWLEDGE: 'பயண ஒப்புதல்', LOADING_ACK: 'ஏற்றல் உறுதி', TRIP_EVENT: 'பயண நிகழ்வு', DELIVERY_SUBMIT: 'டெலிவரி', EXPENSE_SUBMIT: 'செலவு', ADVANCE_REQUEST: 'முன்பணக் கோரிக்கை', INCIDENT_REPORT: 'சம்பவ புகார்',
  SIGNED_LR_POD: 'கையொப்பமிட்ட POD', EXPENSE_RECEIPT: 'செலவு ரசீது', INCIDENT_EVIDENCE: 'சம்பவ ஆதாரம்',
  // Delivery outcome
  COMPLETE: 'முழுமை', PARTIAL: 'பகுதி', FAILED: 'தோல்வி', DAMAGED: 'சேதம்', REFUSED: 'மறுப்பு', PENDING_POD: 'POD நிலுவை',
  // Expense categories and payment methods
  DIESEL: 'டீசல்', PETROL: 'பெட்ரோல்', CNG: 'CNG', TOLL: 'சுங்கம்', FASTAG: 'FASTag', PARKING: 'பார்க்கிங்', LOADING_UNLOADING: 'ஏற்றி இறக்கும் கூலி', DRIVER_ALLOWANCE: 'ஓட்டுநர் படி', VEHICLE_REPAIR: 'வாகனப் பழுது', WEIGHBRIDGE: 'எடை மேடை', MISC: 'இதர',
  UPI: 'UPI', CASH: 'ரொக்கம்', BANK_TRANSFER: 'வங்கிப் பரிமாற்றம்', FUEL_CARD: 'எரிபொருள் அட்டை',
  // Incidents
  VEHICLE_BREAKDOWN: 'வாகனப் பழுது', DELAY: 'தாமதம்', ACCIDENT: 'விபத்து', ROUTE_DISRUPTION: 'வழித்தடத் தடை', CARGO_SHORTAGE: 'சரக்குக் குறைவு', CARGO_DAMAGE: 'சரக்குச் சேதம்', CONSIGNEE_REFUSAL: 'பெறுநர் மறுப்பு', DOCUMENT_DISCREPANCY: 'ஆவண முரண்பாடு', OTHER: 'மற்றவை',
  LOW: 'குறைவு', MEDIUM: 'நடுத்தரம்', HIGH: 'அதிகம்', CRITICAL: 'மிகக் கடுமை',
  // Profile fields
  emergencyContact: 'அவசரத் தொடர்பு', phone: 'தொலைபேசி', address: 'முகவரி'
};

export function label(lang: LanguageCode, code: string): string {
  if (lang === 'ta' && TAMIL[code]) return TAMIL[code];
  return /[a-z]/.test(code) ? code.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase()) : code.replaceAll('_', ' ');
}

/** Rupees with two decimals, however the server wrote the number. */
export function rupees(value: unknown): string {
  return `₹${Number(value ?? 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
