# Customer Portal API Reference

## Customer Endpoints (`/api/customer-portal/*`)
- **Auth**: `POST /auth/login`, `POST /auth/activate`, `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/logout`, `GET /auth/me`
- **Profile & Org Users**: `GET /profile`, `POST /profile/correction-requests`, `PATCH /profile/language`, `GET/POST /users`, `PATCH /users/:id`, `GET/POST /addresses`, `DELETE /addresses/:id`, `GET/POST /templates`, `DELETE /templates/:id`
- **Dashboard**: `GET /dashboard?from=&to=`
- **Enquiries & Quotations**: `GET/POST /enquiries`, `POST /enquiries/estimate`, `GET /quotations`, `GET /quotations/:id`, `GET /quotations/:id/pdf`, `POST /quotations/:id/respond`
- **Bookings**: `GET/POST /bookings`, `GET /bookings/:id`, `POST /bookings/import-preview`, `POST /bookings/import-apply`, `POST /bookings/:id/change-requests`
- **Shipments & Share Links**: `GET /shipments`, `GET /shipments/:id`, `POST /shipments/:id/share-link`, `DELETE /share-links/:id`
- **Documents**: `GET/POST /documents`, `GET /documents/:id/download`, `GET /lorry-receipts/:id/pdf`, `GET /deliveries/:id/ack-pdf`
- **Finance (`customer_portal.finance`)**: `GET /finance/invoices`, `GET /finance/invoices/:id/pdf`, `GET /finance/statement`, `POST /finance/payment-reports`, `POST /finance/invoices/:id/dispute`
- **Support**: `GET/POST /support/tickets`, `GET /support/tickets/:id`, `POST /support/tickets/:id/messages`, `PATCH /support/tickets/:id/reopen`
- **Notifications**: `GET /notifications`, `PATCH /notifications/:id/read`, `POST /notifications/read-all`
- **Reports**: `GET /reports/overview`, `GET /reports/:reportKey/export?format=csv|pdf`

## Public Tracking Endpoint (Rate-Limited, Unauthenticated)
- `GET /api/public/track/:token` — Validates SHA-256 hashed non-revoked, non-expired token; returns minimal non-sensitive tracking milestones only.

## Transporter Admin Endpoints (`/api/admin/customer-portal/*`, `customer_portal.manage`)
- `GET /overview`
- `POST /customers/:customerId/enable`
- `POST /customers/:customerId/invite-user`
- `PATCH /users/:userId/status`
- `PATCH /bookings/:bookingId/review` (`bookings.confirm`)
- `PATCH /change-requests/:id/review`
- `PATCH /payment-reports/:id/verify` (`payments.write`)
- `GET /tickets/:id`, `POST /tickets/:id/messages`, `PATCH /tickets/:id/status`
- `PATCH /correction-requests/:id/review` (`customers.write`)
