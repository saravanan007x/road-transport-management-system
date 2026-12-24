import { createHash, randomBytes } from 'crypto';
import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Request } from 'express';
import { Db } from './db';

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('hex');
export const PERMISSIONS = [
  'company.read','company.write','users.read','users.write','roles.read','roles.write',
  'branches.read','branches.write','masters.read','masters.write',
  'customers.read','customers.write','transporters.read','transporters.write','transporters.payment',
  'vehicles.read','vehicles.write','drivers.read','drivers.write',
  'documents.read','documents.write','audit.read',
  'enquiries.read','enquiries.write',
  'rates.read','rates.write','rates.cost',
  'contracts.read','contracts.write','contracts.approve',
  'quotations.read','quotations.write','quotations.approve','quotations.margin',
  'bookings.read','bookings.write','bookings.confirm','bookings.cancel',
  'consignments.read','consignments.write',
  'lorry_receipts.read','lorry_receipts.write','lorry_receipts.issue','lorry_receipts.cancel',
  'sequences.read','sequences.write',
  'trips.read','trips.write','trips.allocate','trips.dispatch','trips.complete','trips.cancel',
  'loading.read','loading.write',
  'tracking.read','tracking.write','tracking.webhook_manage',
  'deliveries.read','deliveries.write','pod.verify',
  'incidents.read','incidents.write','incidents.resolve',
  'returns.read','returns.write','returns.approve',
  'expenses.read','expenses.write','expenses.approve','expenses.reverse',
  'advances.read','advances.write','advances.approve','advances.disburse',
  'settlements.read','settlements.write','settlements.approve',
  'hire.read','hire.write','hire.approve',
  'vendor_bills.read','vendor_bills.write','vendor_bills.approve',
  'invoices.read','invoices.write','invoices.approve','invoices.finalize','invoices.cancel',
  'payments.read','payments.write','payments.approve',
  'accounts.read','accounts.write',
  'ledger.read','ledger.post','ledger.close_period',
  'finance.reports','trips.financial_close',
  'maintenance.read','maintenance.write','maintenance.approve','maintenance.release',
  'compliance.read','compliance.write','compliance.verify',
  'documents.manage','documents.archive','documents.quarantine',
  'notifications.read','notifications.manage',
  'integrations.read','integrations.manage',
  'imports.read','imports.write','imports.approve',
  'analytics.read','analytics.financial','reports.read','reports.export',
  'driver_app.access','driver_app.manage',
  'customer_portal.access','customer_portal.users','customer_portal.enquiries','customer_portal.bookings',
  'customer_portal.tracking','customer_portal.documents','customer_portal.finance','customer_portal.support',
  'customer_portal.reports','customer_portal.manage'
] as const;
export const defaults: Record<string,string[]> = {
  Owner: [...PERMISSIONS],
  Administrator: [...PERMISSIONS],
  'Branch Manager': PERMISSIONS.filter(x => !['company.write','users.write','roles.write','transporters.payment','ledger.close_period','integrations.manage'].includes(x)),
  'Finance Manager': [
    'company.read','branches.read','masters.read','customers.read','transporters.read','transporters.payment','vehicles.read','drivers.read','documents.read','documents.write','documents.manage','audit.read',
    'rates.read','rates.cost','contracts.read','quotations.read','quotations.margin','bookings.read','consignments.read','lorry_receipts.read','sequences.read',
    'trips.read','deliveries.read','incidents.read','returns.read',
    'expenses.read','expenses.write','expenses.approve','expenses.reverse',
    'advances.read','advances.write','advances.approve','advances.disburse',
    'settlements.read','settlements.write','settlements.approve',
    'hire.read','hire.write','hire.approve',
    'vendor_bills.read','vendor_bills.write','vendor_bills.approve',
    'invoices.read','invoices.write','invoices.approve','invoices.finalize','invoices.cancel',
    'payments.read','payments.write','payments.approve',
    'accounts.read','accounts.write','ledger.read','ledger.post','ledger.close_period','finance.reports','trips.financial_close',
    'maintenance.read','maintenance.approve','compliance.read','notifications.read','imports.read','imports.write','imports.approve',
    'analytics.read','analytics.financial','reports.read','reports.export','customer_portal.manage'
  ],
  'Fleet Maintenance': [
    'company.read','branches.read','masters.read','vehicles.read','vehicles.write','drivers.read','transporters.read',
    'documents.read','documents.write','incidents.read',
    'maintenance.read','maintenance.write','maintenance.approve','maintenance.release',
    'compliance.read','compliance.write','compliance.verify',
    'notifications.read','analytics.read','reports.read','reports.export'
  ],
  'Billing Operator': [
    'company.read','branches.read','masters.read','customers.read','bookings.read','consignments.read','lorry_receipts.read','trips.read','deliveries.read','documents.read',
    'invoices.read','invoices.write','payments.read','notifications.read','reports.read'
  ],
  Cashier: [
    'company.read','branches.read','customers.read','transporters.read','drivers.read','trips.read','documents.read','documents.write',
    'expenses.read','expenses.write','advances.read','advances.disburse','settlements.read','settlements.write',
    'payments.read','payments.write','accounts.read','notifications.read','reports.read'
  ],
  'Expense Approver': [
    'company.read','branches.read','vehicles.read','drivers.read','trips.read','documents.read',
    'expenses.read','expenses.approve','advances.read','advances.approve','settlements.read','settlements.approve',
    'maintenance.read','maintenance.approve','notifications.read','reports.read'
  ],
  Auditor: PERMISSIONS.filter(x => x.endsWith('.read') || x === 'finance.reports' || x === 'analytics.financial' || x === 'reports.export'),
  'Transport Manager': [
    'company.read','branches.read','masters.read','customers.read','transporters.read','vehicles.read','vehicles.write','drivers.read','drivers.write',
    'documents.read','documents.write','documents.manage','bookings.read','consignments.read','consignments.write','lorry_receipts.read','lorry_receipts.write','lorry_receipts.issue',
    'rates.read','contracts.read','sequences.read',
    'trips.read','trips.write','trips.allocate','trips.dispatch','trips.complete','trips.cancel',
    'loading.read','loading.write','tracking.read','tracking.write','tracking.webhook_manage',
    'deliveries.read','deliveries.write','pod.verify',
    'incidents.read','incidents.write','incidents.resolve','returns.read','returns.write','returns.approve',
    'expenses.read','expenses.write','advances.read','advances.write','hire.read','hire.write',
    'maintenance.read','maintenance.write','maintenance.approve','maintenance.release',
    'compliance.read','compliance.write','compliance.verify',
    'notifications.read','integrations.read','imports.read','imports.write',
    'analytics.read','reports.read','reports.export','driver_app.manage','customer_portal.manage'
  ],
  Dispatcher: [
    'company.read','branches.read','masters.read','customers.read','customers.write',
    'transporters.read','transporters.write','vehicles.read','vehicles.write','drivers.read','drivers.write',
    'documents.read','documents.write',
    'enquiries.read','rates.read','contracts.read','quotations.read','bookings.read',
    'consignments.read','consignments.write','lorry_receipts.read','lorry_receipts.write','lorry_receipts.issue',
    'trips.read','trips.write','trips.allocate','trips.dispatch','loading.read','loading.write',
    'tracking.read','tracking.write','deliveries.read','incidents.read','incidents.write','returns.read','returns.write',
    'expenses.read','expenses.write','advances.read','advances.write',
    'maintenance.read','maintenance.write','compliance.read','notifications.read','reports.read','driver_app.manage','customer_portal.manage'
  ],
  'Loading Supervisor': [
    'company.read','branches.read','masters.read','vehicles.read','drivers.read','documents.read','documents.write',
    'bookings.read','consignments.read','lorry_receipts.read','trips.read','loading.read','loading.write','incidents.read','incidents.write','expenses.read','expenses.write',
    'compliance.read','notifications.read'
  ],
  'Tracking Operator': [
    'company.read','branches.read','vehicles.read','drivers.read','bookings.read','consignments.read','lorry_receipts.read',
    'trips.read','tracking.read','tracking.write','deliveries.read','incidents.read','incidents.write','notifications.read'
  ],
  'Delivery Verifier': [
    'company.read','branches.read','customers.read','documents.read','documents.write',
    'bookings.read','consignments.read','lorry_receipts.read','trips.read','trips.complete',
    'tracking.read','deliveries.read','deliveries.write','pod.verify','incidents.read','incidents.write','returns.read','returns.write','notifications.read'
  ],
  Accountant: [
    'company.read','branches.read','masters.read','customers.read','customers.write',
    'transporters.read','transporters.write','transporters.payment','vehicles.read','drivers.read','documents.read','documents.write','documents.manage',
    'enquiries.read','rates.read','rates.write','rates.cost',
    'contracts.read','contracts.write','contracts.approve',
    'quotations.read','quotations.approve','quotations.margin',
    'bookings.read','consignments.read','lorry_receipts.read','sequences.read',
    'trips.read','deliveries.read','incidents.read','returns.read',
    'expenses.read','expenses.write','expenses.approve',
    'advances.read','advances.write','advances.approve','advances.disburse',
    'settlements.read','settlements.write','settlements.approve',
    'hire.read','hire.write','hire.approve',
    'vendor_bills.read','vendor_bills.write','vendor_bills.approve',
    'invoices.read','invoices.write','invoices.approve','invoices.finalize',
    'payments.read','payments.write','payments.approve',
    'accounts.read','accounts.write','ledger.read','ledger.post','finance.reports','trips.financial_close',
    'maintenance.read','compliance.read','notifications.read','imports.read','imports.write','imports.approve',
    'analytics.read','analytics.financial','reports.read','reports.export','customer_portal.manage'
  ],
  'Booking Operator': [
    'company.read','branches.read','masters.read','customers.read','customers.write',
    'transporters.read','transporters.write','vehicles.read','drivers.read','documents.read',
    'enquiries.read','enquiries.write','rates.read','contracts.read',
    'quotations.read','quotations.write',
    'bookings.read','bookings.write','bookings.confirm',
    'consignments.read','consignments.write',
    'lorry_receipts.read','lorry_receipts.write','lorry_receipts.issue','sequences.read',
    'trips.read','tracking.read','deliveries.read','notifications.read','reports.read','customer_portal.manage'
  ],
  Viewer: PERMISSIONS.filter(x => x.endsWith('.read') && !['audit.read','ledger.read','accounts.read','integrations.read'].includes(x)),
  Driver: ['driver_app.access'],
  'Customer Administrator': [
    'customer_portal.access','customer_portal.users','customer_portal.enquiries','customer_portal.bookings',
    'customer_portal.tracking','customer_portal.documents','customer_portal.finance','customer_portal.support','customer_portal.reports'
  ],
  'Customer Booking Operator': [
    'customer_portal.access','customer_portal.enquiries','customer_portal.bookings',
    'customer_portal.tracking','customer_portal.documents','customer_portal.support','customer_portal.reports'
  ],
  'Customer Shipment Viewer': [
    'customer_portal.access','customer_portal.tracking','customer_portal.documents','customer_portal.support'
  ],
  'Customer Finance User': [
    'customer_portal.access','customer_portal.documents','customer_portal.finance','customer_portal.support','customer_portal.reports'
  ],
  'Customer Auditor': [
    'customer_portal.access','customer_portal.tracking','customer_portal.documents','customer_portal.finance','customer_portal.reports'
  ]
};
export type Actor = { id: string; companyId: string; name: string; email: string; platformAdmin: boolean; permissions: string[]; allBranches: boolean; branchIds: string[]; roleName?: string; driverId?: string | null; customerId?: string | null; customerLocationIds?: string[]; sessionId?: string };
export function extractSessionToken(req: Request): string | null {
  const cookieToken = req.cookies?.sid;
  if (cookieToken && typeof cookieToken === 'string') return cookieToken;
  const auth = req.headers?.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const bearer = auth.slice(7).trim();
    if (bearer.length >= 16) return bearer;
  }
  return null;
}
export async function actorFromRequest(db: Db, req: Request): Promise<Actor> {
  const token = extractSessionToken(req);
  if (!token) throw new UnauthorizedException();
  const session = await db.session.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: { include: { role: true, branches: true, company: true, driver: true, customer: true } } } });
  if (!session || session.revokedAt || session.expiresAt <= new Date() || !session.user.active || (session.user.company && !session.user.company.active)) throw new UnauthorizedException();
  const u = session.user;
  if (u.driverId && u.driver && !u.driver.active) throw new UnauthorizedException();
  if (u.customerId && (!u.customer || !u.customer.active || !u.customer.portalEnabled)) throw new UnauthorizedException();
  return { id: u.id, companyId: u.companyId || '', name: u.name, email: u.email, platformAdmin: u.platformAdmin, permissions: u.role?.permissions || [], allBranches: ['Owner','Administrator'].includes(u.role?.name || ''), branchIds: u.branches.map(b => b.branchId), roleName: u.role?.name, driverId: u.driverId || null, customerId: u.customerId || null, customerLocationIds: u.customerLocationIds || [], sessionId: session.id };
}
export function requirePermission(actor: Actor, permission: string) {
  if (!actor.companyId || !actor.permissions.includes(permission)) throw new ForbiddenException('Permission denied');
}
export function requireBranch(actor: Actor, branchId?: string | null) {
  if (!actor.allBranches && (!branchId || !actor.branchIds.includes(branchId))) throw new NotFoundException();
}
export function branchWhere(actor: Actor) { return actor.allBranches ? {} : { branchId: { in: actor.branchIds } }; }
export function checkUuid(value: string) { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new NotFoundException(); }
