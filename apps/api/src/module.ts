import { Module } from '@nestjs/common';
import { Db } from './db';
import { AuthController, AuthService } from './auth';
import { ResourceController, ResourceService } from './resources';
import { DocumentsController, DocumentsService } from './documents';
import { MailService } from './mail';
import { EnquiriesController, EnquiriesService } from './enquiries';
import { ContractsController, RateCardsController, RatesService } from './rates';
import { QuotationsController, QuotationsService } from './quotations';
import { BookingsController, BookingsService } from './bookings';
import { ConsignmentsController, ConsignmentsService, DocumentSequencesController, LorryReceiptsController } from './consignments';
import { TripsController, TripsService } from './trips';
import { TrackingController, TrackingService } from './tracking';
import { DeliveriesController, DeliveriesService } from './deliveries';
import { IncidentsController, IncidentsService, ReturnsController } from './incidents';
import { LedgerController, LedgerService } from './ledger';
import { ExpensesController, ExpensesService } from './expenses';
import { DriverAdvancesController, DriverSettlementsController, DriversFinanceService } from './drivers-finance';
import { VehicleHireController, VendorBillsController, VendorFinanceService } from './vendor-finance';
import { InvoicesController, InvoicingService } from './invoicing';
import { FinanceReportsController, PaymentsController, PaymentsService } from './payments';
import { HealthController, OpsDiagnosticsController } from './logger';
import { ComplianceController, MaintenanceController, MaintenanceService } from './maintenance';
import { NotificationsController, NotificationsService } from './notifications';
import { ImportsController, IntegrationsController, IntegrationsService } from './integrations';
import { AnalyticsController, AnalyticsService, ReportsController } from './analytics';
import { AdminDriverAppController, DriverAppController, DriverAppService } from './driver-app';
import { AdminCustomerPortalController, CustomerPortalController, CustomerPortalService, PublicTrackingController } from './customer-portal';

@Module({
  controllers: [
    AuthController,
    DocumentsController,
    EnquiriesController,
    RateCardsController,
    ContractsController,
    QuotationsController,
    BookingsController,
    ConsignmentsController,
    LorryReceiptsController,
    DocumentSequencesController,
    TripsController,
    TrackingController,
    DeliveriesController,
    IncidentsController,
    ReturnsController,
    LedgerController,
    ExpensesController,
    DriverAdvancesController,
    DriverSettlementsController,
    VehicleHireController,
    VendorBillsController,
    InvoicesController,
    PaymentsController,
    FinanceReportsController,
    HealthController,
    OpsDiagnosticsController,
    MaintenanceController,
    ComplianceController,
    NotificationsController,
    IntegrationsController,
    ImportsController,
    AnalyticsController,
    ReportsController,
    DriverAppController,
    AdminDriverAppController,
    CustomerPortalController,
    PublicTrackingController,
    AdminCustomerPortalController,
    ResourceController
  ],
  providers: [
    Db,
    MailService,
    AuthService,
    ResourceService,
    DocumentsService,
    EnquiriesService,
    RatesService,
    QuotationsService,
    BookingsService,
    ConsignmentsService,
    TripsService,
    TrackingService,
    DeliveriesService,
    IncidentsService,
    LedgerService,
    ExpensesService,
    DriversFinanceService,
    VendorFinanceService,
    InvoicingService,
    PaymentsService,
    MaintenanceService,
    NotificationsService,
    IntegrationsService,
    AnalyticsService,
    DriverAppService,
    CustomerPortalService
  ]
})
export class AppModule {}
