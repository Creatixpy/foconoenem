import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const db = vi.hoisted(() => ({
  rpc: vi.fn(), update: vi.fn(), upsert: vi.fn(), find: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db/server', () => ({
  createAdminClient: () => ({
    rpc: db.rpc,
    from: (table: string) => ({
      update: (data: unknown) => ({ eq: () => db.update(table, data) }),
      upsert: (data: unknown) => {
        db.upsert(table, data);
        return { error: null, select: () => ({ single: async () => ({ data, error: null }) }) };
      },
      select: () => ({ eq: () => ({ abortSignal: () => ({ maybeSingle: db.find }) }) }),
    }),
  }),
}));

import { POST } from '../../app/api/doacao/webhook/route';
import { getStripe } from '../../lib/server/stripe';

const owner = 'd675c665-57f3-4fa3-84de-9ed8bbd28251';
const signingKey = 'test-signing-key';
const subscription = {
  id: 'sub_fixture', customer: 'cus_fixture', status: 'active', metadata: { supabase_user_id: owner },
  items: { data: [{ price: { id: 'price_max' }, current_period_start: 1_800_000_000, current_period_end: 1_810_000_000 }] },
};
const donation = { id: 'cs_donation', mode: 'payment', client_reference_id: owner, payment_status: 'paid', amount_total: 1000, currency: 'brl' };

function signed(type: string, object: unknown, tamper = false) {
  const payload = JSON.stringify({ id: 'evt_fixture', type, created: Math.floor(Date.now() / 1000), livemode: false, data: { object } });
  const signature = getStripe().webhooks.generateTestHeaderString({ payload, secret: signingKey });
  return new NextRequest('https://site.test/api/doacao/webhook', {
    method: 'POST', headers: { 'stripe-signature': signature }, body: payload + (tamper ? ' ' : ''),
  });
}

beforeEach(() => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'test-local-stripe');
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', signingKey);
  vi.stubEnv('STRIPE_MAX_PRICE_ID', 'price_max');
  db.rpc.mockResolvedValue({ data: 'claimed', error: null });
  db.find.mockResolvedValue({ data: null, error: null });
  db.update.mockResolvedValue({ error: null });
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); vi.restoreAllMocks(); });

describe('webhook Stripe com assinatura local e eventos de teste', () => {
  it('rejeita a alteração de um único byte antes de reivindicar o evento', async () => {
    const res = await POST(signed('checkout.session.completed', donation, true));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(owner);
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it.each([
    ['checkout.session.completed', donation, 'claim_donation_event', 'donation_checkouts'],
    ['customer.subscription.created', subscription, 'claim_subscription_event', 'subscriptions'],
  ] as const)('aplica %s uma vez, sem tomar posse de outro processamento', async (type, object, rpc, table) => {
    db.rpc.mockResolvedValueOnce({ data: 'in_progress' }).mockResolvedValueOnce({ data: 'claimed' }).mockResolvedValueOnce({ data: 'duplicate' });
    const first = await POST(signed(type, object));
    expect(first.status).toBe(409);
    expect(first.headers.get('retry-after')).toBe('10');
    expect(db.upsert).not.toHaveBeenCalled();
    expect(await (await POST(signed(type, object))).json()).toMatchObject({ status: 'processed' });
    expect(await (await POST(signed(type, object))).json()).toMatchObject({ duplicate: true });
    expect(db.rpc).toHaveBeenCalledWith(rpc, expect.objectContaining({ p_event: expect.objectContaining({ stripe_event_id: 'evt_fixture' }) }));
    expect(db.upsert).toHaveBeenCalledExactlyOnceWith(table, expect.anything());
    expect(db.update).toHaveBeenCalledTimes(1);
  });

  it.each([
    { parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_fixture' } } },
    { subscription: 'sub_fixture' },
  ])('reconhece a assinatura em faturas atuais e antigas', async (invoice) => {
    db.rpc.mockResolvedValue({ data: 'duplicate' });
    await POST(signed('invoice.paid', { id: 'in_fixture', ...invoice }));
    expect(db.rpc).toHaveBeenCalledWith('claim_subscription_event', {
      p_event: expect.objectContaining({ stripe_subscription_id: 'sub_fixture' }),
    });
  });

  it('não habilita Max com uma assinatura de outro produto', async () => {
    const res = await POST(signed('customer.subscription.created', {
      ...subscription, items: { data: [{ ...subscription.items.data[0], price: { id: 'price_other' } }] },
    }));
    expect(await res.json()).toMatchObject({ status: 'ignored' });
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it('conserva uma assinatura Max existente com seu preço anterior', async () => {
    db.find.mockResolvedValue({ data: { user_id: owner, stripe_subscription_id: subscription.id, stripe_price_id: 'price_max' } });
    vi.stubEnv('STRIPE_MAX_PRICE_ID', 'price_new');
    expect((await POST(signed('customer.subscription.deleted', { ...subscription, status: 'canceled' }))).status).toBe(200);
    expect(db.upsert).toHaveBeenCalledWith('subscriptions', expect.objectContaining({ user_id: owner, status: 'canceled' }));
  });

  it('não transfere a assinatura entre usuários quando os identificadores divergem', async () => {
    db.find.mockResolvedValue({ data: { user_id: crypto.randomUUID(), stripe_subscription_id: subscription.id } });
    expect((await POST(signed('customer.subscription.updated', subscription))).status).toBe(500);
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it.each([['checkout.session.completed', donation], ['customer.subscription.updated', subscription]] as const)(
    'não altera o estado de %s se a reivindicação falhou', async (type, object) => {
      db.rpc.mockResolvedValue({ data: null, error: { message: 'private-database-error' } });
      const res = await POST(signed(type, object));
      expect(res.status).toBe(500);
      expect(await res.text()).not.toContain('private-database-error');
      expect(db.update).not.toHaveBeenCalled();
      expect(db.upsert).not.toHaveBeenCalled();
    }
  );
});
