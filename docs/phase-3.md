# Phase 3 Implementation Specification — Transportation Operations

## Scope Delivered (Modules 13–17)

Phase 3 extends the Phase 1 foundation and Phase 2 sales/booking ERP with end-to-end Indian road transportation operations supporting owned, attached, hired market, and third-party transporter vehicles:

1. **Module 13 — Trip Planning & Vehicle Allocation**:
   - Retrieves confirmed bookings (`readyForDispatch = true`) and unallocated consignments into a unified Trip Planning Board (`GET /api/trips/planning-queue`).
   - Supports FTL and consolidated multi-booking PTL trips, multi-stop routes (`PICKUP`, `INTERMEDIATE`, `TRANSSHIPMENT`, `DELIVERY`), hired-vehicle rate card/contract references (without Phase 4 vendor settlement), Trip Calendar, Available Vehicle Register, and Driver Selection.
   - Transactional PostgreSQL row-level locking (`SELECT ... FOR UPDATE` on `Vehicle` and `Driver`) prevents double allocation under concurrent requests. Validates vehicle/driver availability, overlapping trip windows, load capacity (`plannedWeightKg <= vehicle.loadCapacity`), driver licence expiry, and vehicle/driver compliance document expiry before confirming allocation.
   - Normalized `TripConsignment` shipment legs and append-only `TripVehicleAssignment` / `TripDriverAssignment` histories preserve complete movement and replacement records.
2. **Module 14 — Loading, Challan & Dispatch Management**:
   - Captures planned vs actual loaded packages & weight per consignment, shortage/damage observations, loading supervisor, seal numbers, vehicle physical inspection pass/fail, private loading photo uploads, and customer invoice / e-way bill references (explicitly without claiming government NIC portal verification or e-way bill generation).
   - Configurable pre-dispatch checklists validate driver docs, vehicle docs, load capacity, consignment documentation, and vehicle inspection before transitioning to `READY_FOR_DISPATCH`.
   - Integrates allocated vehicle & driver details into Phase 2 draft Lorry Receipts (`POST /api/trips/:id/issue-lrs`, idempotent) so final LRs are issued only after validations pass.
   - Generates unique company-scoped printable PDFs with preserved snapshots (`TripChallan`): **Transport Challan**, **Trip Sheet**, **Loading Manifest**, and **Delivery Manifest**.
   - Idempotent dispatch release (`POST /api/trips/:id/dispatch`) records actual departure timestamp, vehicle odometer reading, dispatching employee, and remarks, transitions vehicle/driver to `ON_TRIP`, updates consignment legs to `IN_TRANSIT`, and appends the initial tracking event.
3. **Module 15 — Shipment Tracking & Trip Status Management**:
   - Centralized Control Tower (`GET /api/tracking/control-tower`) reporting genuine database counts: active trips, delayed trips, vehicles awaiting dispatch, consignments in transit, trips awaiting delivery, and open exceptions.
   - Append-only `TrackingEvent` history distinguishing manually reported updates (`MANUAL_CALL`, `DRIVER_UPDATE`, `EMPLOYEE_INPUT`, `isGpsVerified = false`) from authenticated GPS webhook telemetry (`GPS_WEBHOOK`, `isGpsVerified = true`).
   - Secure multi-tenant webhook ingestion (`POST /api/tracking/webhooks/:provider`) authenticated via `X-Company-Id` + `X-Webhook-Secret` (SHA-256 hashed in `TrackingIntegration`), schema validation, and duplicate-event prevention (`@@unique([companyId, tripId, externalEventId])`). Never fabricates GPS coordinates or ETAs.
4. **Module 16 — Delivery & Proof of Delivery Management**:
   - Consignment & stop-level delivery recording (`POST /api/deliveries`, idempotent) supporting `COMPLETE`, `PARTIAL`, `FAILED`, `DAMAGED`, `REFUSED`, and `PENDING_POD` outcomes across multiple attempts.
   - Row-locked backend reconciliation prevents `accepted + damaged + shortage` across attempts from exceeding actual loaded/available packages.
   - Private authenticated file storage (`/api/documents` with `kind=delivery`) enforcing file signature, type, and size validation, tenant & branch isolation, protected downloads, and an explicit malware-scanning integration hook (`scanStatus = NOT_SCANNED` until an AV daemon is configured).
   - POD verification workflow (`PENDING_UPLOAD` → `SUBMITTED` → `VERIFIED` / `REJECTED` → `RESUBMITTED`), Delivery Register, Pending POD Queue, Delivery Exception Queue, and printable Delivery Acknowledgement PDFs.
   - Operational Trip Completion (`POST /api/trips/:id/complete`, idempotent) requires all linked consignment legs to resolve delivery or return obligations, while keeping `trip.status = COMPLETED`, `delivery.podStatus`, and `trip.financialSettlementStatus = PENDING` strictly separate.
5. **Module 17 — Incident, Cancellation & Return Management**:
   - Structured `OperationalIncident` tracking (`VEHICLE_BREAKDOWN`, `ACCIDENT`, `DELAY`, `ROUTE_DISRUPTION`, `CARGO_SHORTAGE`, `CARGO_DAMAGE`, `DRIVER_UNAVAILABLE`, `CONSIGNEE_REFUSAL`, `FAILED_DELIVERY`, `DOCUMENT_DISCREPANCY`, `OTHER`) linkable to trips, vehicles, drivers, transporters, consignments, bookings, and stops.
   - Controlled vehicle replacement (`POST /api/trips/:id/replace-vehicle`), driver reassignment (`POST /api/trips/:id/reassign-driver`), trip rescheduling (`PATCH /api/trips/:id/reschedule`), and shipment transfer/transshipment (`POST /api/trips/:id/transfer-consignment`) preserving all historical legs and assignments.
   - Pre-dispatch vs post-dispatch trip cancellation (`POST /api/trips/:id/cancel`) with mandatory reasons, blocking cancellation after deliveries are recorded.
   - Separate `ReturnMovement` workflow (`RETURN_TO_ORIGIN`, `RETURN_TO_ALTERNATIVE`) for undelivered/refused cargo with approval tracking, preserving issued LR numbers, delivery records, and trip history without fabricating refunds, penalties, or claims.

## State-Transition Diagrams

### Trip Lifecycle

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> PLANNED
    DRAFT --> VEHICLE_ALLOCATED
    PLANNED --> VEHICLE_ALLOCATED
    VEHICLE_ALLOCATED --> LOADING
    LOADING --> READY_FOR_DISPATCH
    READY_FOR_DISPATCH --> DISPATCHED
    DISPATCHED --> IN_TRANSIT
    IN_TRANSIT --> AT_STOP
    AT_STOP --> IN_TRANSIT
    IN_TRANSIT --> OUT_FOR_DELIVERY
    AT_STOP --> OUT_FOR_DELIVERY
    OUT_FOR_DELIVERY --> COMPLETED
    IN_TRANSIT --> COMPLETED
    PLANNED --> ON_HOLD
    VEHICLE_ALLOCATED --> ON_HOLD
    IN_TRANSIT --> ON_HOLD
    ON_HOLD --> IN_TRANSIT
    PLANNED --> CANCELLED: Pre-dispatch
    VEHICLE_ALLOCATED --> CANCELLED: Pre-dispatch
    DISPATCHED --> CANCELLED: Post-dispatch (no deliveries)
```

### Consignment Operational Lifecycle

```mermaid
stateDiagram-v2
    [*] --> AWAITING_VEHICLE_ALLOCATION
    AWAITING_VEHICLE_ALLOCATION --> ALLOCATED
    ALLOCATED --> LOADED
    LOADED --> IN_TRANSIT
    IN_TRANSIT --> OUT_FOR_DELIVERY
    OUT_FOR_DELIVERY --> DELIVERED
    OUT_FOR_DELIVERY --> PARTIALLY_DELIVERED
    PARTIALLY_DELIVERED --> DELIVERED
    OUT_FOR_DELIVERY --> FAILED_DELIVERY
    OUT_FOR_DELIVERY --> REFUSED
    REFUSED --> RETURN_INITIATED
    PARTIALLY_DELIVERED --> RETURN_INITIATED
    RETURN_INITIATED --> RETURNED
```

## Database Migration & Models

Migration: `apps/api/prisma/migrations/20261224180000_phase3_transport_operations/migration.sql`

- New tables: `Trip`, `TripStop`, `TripConsignment`, `TripVehicleAssignment`, `TripDriverAssignment`, `TripChallan`, `TrackingEvent`, `TrackingIntegration`, `DeliveryRecord`, `OperationalIncident`, `ReturnMovement`, `IdempotencyKey`.
- Non-destructive extension to `Document`: nullable `tripId`, `consignmentId`, `deliveryId`, `incidentId`, `category`, `scanStatus`.

## API Endpoints

- **Trips, Allocation, Loading & Dispatch**: `GET /api/trips/planning-queue`, `GET/POST /api/trips`, `GET /api/trips/:id`, `POST /api/trips/:id/allocate`, `POST /api/trips/:id/loading`, `POST /api/trips/:id/checklist`, `POST /api/trips/:id/issue-lrs`, `POST /api/trips/:id/documents`, `GET /api/trips/:id/documents/:docId/pdf`, `POST /api/trips/:id/dispatch`, `POST /api/trips/:id/replace-vehicle`, `POST /api/trips/:id/reassign-driver`, `PATCH /api/trips/:id/reschedule`, `POST /api/trips/:id/transfer-consignment`, `POST /api/trips/:id/complete`, `POST /api/trips/:id/cancel`
- **Tracking & Webhooks**: `GET /api/tracking/control-tower`, `GET/POST /api/tracking/trips/:id/events`, `GET/POST /api/tracking/integrations`, `POST /api/tracking/webhooks/:provider`
- **Deliveries & POD**: `GET/POST /api/deliveries`, `GET /api/deliveries/:id`, `PATCH /api/deliveries/:id/pod-verify`, `GET /api/deliveries/:id/pdf`
- **Incidents & Returns**: `GET/POST /api/incidents`, `GET/PATCH /api/incidents/:id`, `GET/POST /api/returns`, `GET /api/returns/:id`, `PATCH /api/returns/:id/status`

## Permission Matrix (Phase 3 Roles)

| Role | Trips & Allocation | Loading & Dispatch | Tracking & Webhooks | Delivery & POD | Incidents & Returns |
|---|---|---|---|---|---|
| Owner / Administrator | Full | Full | Full | Full | Full |
| Branch Manager | Full (branch) | Full (branch) | Full (branch) | Full (branch) | Full (branch) |
| Transport Manager | Full | Full | Full | Full | Full |
| Dispatcher | Plan, Allocate, Dispatch | Read/Write + Issue LR | Read/Write | Read | Read/Write |
| Loading Supervisor | Read | Read/Write | None | None | Read/Write |
| Tracking Operator | Read | None | Read/Write | Read | Read/Write |
| Delivery Verifier | Read, Complete | None | Read | Full + Verify POD | Read/Write |
| Accountant / Booking Operator / Viewer | Read only | None | Read (Ops/Viewer) | Read | Read |

## Optional Demo Dataset

To populate a realistic Indian road transport demonstration workspace (Deccan Highway Roadlines Pvt Ltd) in a **non-production** development database only:

```powershell
$env:ALLOW_DEMO_SEED = 'true'
$env:DEMO_OWNER_PASSWORD = 'Your-Dev-Only-Password-123!'
npm run seed:demo -w @webd3/api
```

The seed script refuses execution when `NODE_ENV=production` or without `ALLOW_DEMO_SEED=true`.
