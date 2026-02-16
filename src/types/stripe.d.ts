declare module 'stripe' {
  interface StripeInstance {
    customers: { create: (opts: object) => Promise<{ id: string }> };
    checkout: { sessions: { create: (opts: object) => Promise<{ url: string | null }> } };
    billingPortal: { sessions: { create: (opts: object) => Promise<{ url: string }> } };
    subscriptions: { retrieve: (id: string) => Promise<object> };
    webhooks: { constructEvent: (payload: Buffer, sig: string, secret: string) => object };
  }
  namespace Stripe {
    namespace Checkout {
      interface Session {
        metadata?: { organizationId?: string };
        subscription?: string | null;
        customer?: string | null;
      }
    }
    interface Subscription {
      id: string;
      status: string;
      metadata?: { organizationId?: string };
    }
    interface Event {
      type: string;
      data: { object: object };
    }
  }
  const Stripe: new (key: string, opts?: { apiVersion?: string }) => StripeInstance;
  export default Stripe;
  export type { StripeInstance as Stripe };
}
