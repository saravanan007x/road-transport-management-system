export type PortalLang = 'en' | 'ta';

const dict: Record<PortalLang, Record<string, string>> = {
  en: {
    brand: 'Web D3 Customer Portal',
    dashboard: 'Dashboard',
    quotations: 'Quotations',
    bookings: 'Bookings',
    shipments: 'Shipments',
    documents: 'Documents',
    finance: 'Finance',
    support: 'Support',
    reports: 'Reports',
    settings: 'Settings',
    signOut: 'Sign out',
    signIn: 'Sign in',
    activateAccount: 'Activate account',
    forgotPassword: 'Forgot password?',
    resetPassword: 'Reset password',
    requestQuote: 'Request Quotation',
    newBooking: 'New Booking Request',
    trackShipment: 'Track Shipment',
    emptyStateTitle: 'No records yet',
    indicativeOnly: 'Indicative Estimate Only',
    pendingVerification: 'Pending Finance Verification'
  },
  ta: {
    brand: 'Web D3 வாடிக்கையாளர் தளம்',
    dashboard: 'முகப்பு',
    quotations: 'விலைப்புள்ளிகள்',
    bookings: 'முன்பதிவுகள்',
    shipments: 'சரக்கு கண்காணிப்பு',
    documents: 'ஆவணங்கள்',
    finance: 'நிதி & பில்கள்',
    support: 'உதவி மையம்',
    reports: 'அறிக்கைகள்',
    settings: 'அமைப்புகள்',
    signOut: 'வெளியேறு',
    signIn: 'உள்நுழைக',
    activateAccount: 'கணக்கை இயக்குக',
    forgotPassword: 'கடவுச்சொல் மறந்ததா?',
    resetPassword: 'கடவுச்சொல் மாற்றுக',
    requestQuote: 'விலைப்புள்ளி கோருக',
    newBooking: 'புதிய முன்பதிவு',
    trackShipment: 'சரக்கு நிலை அறிக',
    emptyStateTitle: 'தகவல்கள் எதுவும் இல்லை',
    indicativeOnly: 'மாதிரி மதிப்பீடு மட்டுமே',
    pendingVerification: 'நிதி சரிபார்ப்பு நிலுவையில்'
  }
};

export function t(lang: PortalLang, key: string): string {
  return dict[lang]?.[key] || dict.en[key] || key;
}
