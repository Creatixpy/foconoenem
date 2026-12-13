import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
  userId: '9d858bcf-70d2-4c38-97ef-3310ceae9bcd',
  verify: vi.fn(), deleteUser: vi.fn(), remove: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/server/auth-request', () => ({
  resolveRequestUserFromCookies: async () => ({
    userId: auth.userId, user: { email: 'student@example.test', app_metadata: { providers: ['email'] } },
  }),
}));
vi.mock('@/lib/server/rate-limit', () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { signInWithPassword: auth.verify, signOut: vi.fn() } }),
}));
vi.mock('@/lib/db/server', () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      delete: () => ({
        eq: (key: string, id: string) => auth.remove(table, key, id),
        or: (filters: string) => auth.remove(table, filters),
      }),
    }),
    auth: { admin: { deleteUser: auth.deleteUser } },
  }),
}));

import { POST } from '../../app/api/conta/excluir/route';

function submit() {
  return POST(new NextRequest('https://site.test/api/conta/excluir', {
    method: 'POST', headers: { origin: 'https://site.test' }, body: JSON.stringify({ password: crypto.randomUUID() }),
  }));
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://database.test');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test-public-key');
  auth.verify.mockResolvedValue({ data: { user: { id: auth.userId } }, error: null });
  auth.deleteUser.mockResolvedValue({ error: null });
  auth.remove.mockResolvedValue({ error: null });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); vi.resetAllMocks(); });

describe('exclusão de conta', () => {
  it('exclui os registros dependentes do aluno antes dos resultados e do usuário Auth', async () => {
    expect((await submit()).status).toBe(200);
    const rows = auth.remove.mock.calls;
    for (const [child, parent] of [['essay_submissions', 'essay_results'], ['quiz_attempts', 'quiz_results']]) {
      const index = (table: string) => rows.findIndex(([name]) => name === table);
      expect(index(child)).toBeGreaterThanOrEqual(0);
      expect(index(child)).toBeLessThan(index(parent));
    }
    expect(rows).toContainEqual(['analytics_events', 'user_id', auth.userId]);
    for (const [table, ...filter] of rows) {
      expect(filter).toEqual(table === 'rate_limits'
        ? [`identifier.eq.${auth.userId},identifier.like.${auth.userId}:%`]
        : ['user_id', auth.userId]);
    }
    expect(auth.deleteUser).toHaveBeenCalledExactlyOnceWith(auth.userId);
    expect(auth.remove.mock.invocationCallOrder.at(-1)).toBeLessThan(auth.deleteUser.mock.invocationCallOrder[0]);
  });

  it.each([
    { data: { user: null }, error: { code: 'invalid_credentials' } },
    { data: { user: { id: crypto.randomUUID() } }, error: null },
  ])('impede exclusão sem reconfirmar a mesma identidade', async (result) => {
    auth.verify.mockResolvedValue(result);
    expect((await submit()).status).toBe(401);
    expect(auth.remove).not.toHaveBeenCalled();
    expect(auth.deleteUser).not.toHaveBeenCalled();
  });

  it('conserva o usuário Auth se a exclusão dos dados falhar', async () => {
    auth.remove.mockResolvedValueOnce({ error: { code: 'unavailable' } });
    expect((await submit()).status).toBe(500);
    expect(auth.deleteUser).not.toHaveBeenCalled();
  });
});
