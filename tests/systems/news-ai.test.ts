import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  client: vi.fn(), authorize: vi.fn(), log: vi.fn(), invalidate: vi.fn(), providers: vi.fn(),
  chat: vi.fn(), save: vi.fn(), rpc: vi.fn(), search: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidateTag: mocks.invalidate }));
vi.mock('@/lib/db/server', () => ({ createAdminClient: mocks.client }));
vi.mock('@/lib/server/admin-auth', () => ({ authorizeAdmin: mocks.authorize, logAdminAction: mocks.log }));
vi.mock('@/lib/server/request-origin', () => ({ ensureTrustedOrigin: () => null }));
vi.mock('@/lib/server/rate-limit', () => ({ checkRateLimit: async () => ({ allowed: true }) }));
vi.mock('@/lib/server/noticias', () => ({ searchNoticias: mocks.search }));
vi.mock('@/lib/ai/groq', async (original) => ({
  ...await original<typeof import('../../lib/ai/groq')>(), buildGroqProviders: mocks.providers,
}));

import { POST as moderate } from '../../app/api/noticias/admin/moderar/route';
import { POST as summarize } from '../../app/api/noticias/gpt-busca/route';
import { refreshHighlights } from '../../lib/server/news-highlights';

const article = { id: '7656cb37-4edd-47dd-8863-7735a1fe4596', titulo: 'Inscrições do Enem', data_publicacao: '2026-09-02' };
const response = (content: string | null) => ({ choices: [{ message: { content }, finish_reason: 'stop' }] });
const request = (signal?: AbortSignal) => new NextRequest('https://site.test/api/noticias', {
  method: 'POST', body: JSON.stringify({ termo: 'Enem' }), signal,
});

function database(pending = [article], approved: typeof article[] = []) {
  return {
    rpc: mocks.rpc,
    from: () => ({
      select: () => ({
        eq: (_key: string, value: string) => ({
          order: () => ({ limit: () => ({ abortSignal: async () => ({ data: value === 'pendente' ? pending : approved }) }) }),
          gte: () => ({ order: () => ({ limit: () => ({ abortSignal: async () => ({ data: approved }) }) }) }),
        }),
      }),
      update: mocks.save,
    }),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.authorize.mockResolvedValue({ authorized: true, user: { email: 'admin@example.test' } });
  mocks.providers.mockResolvedValue(['primary', 'fallback'].map((name) => ({
    name, model: name, client: { chat: { completions: { create: mocks.chat } } },
  })));
  mocks.client.mockReturnValue(database());
  mocks.search.mockResolvedValue([article]);
  mocks.rpc.mockResolvedValue({ error: null });
  mocks.save.mockReturnValue({
    in: () => ({ eq: () => ({ select: async () => ({ data: [{ id: article.id }], error: null }) }) }),
  });
});
afterEach(() => vi.restoreAllMocks());

describe('moderação automática', () => {
  it.each(['', null, 'talvez', 'IRRELEVANTE ou RELEVANTE', 'RELEVANTE.'])('deixa pendente ao esgotar respostas inválidas (%s)', async (answer) => {
    mocks.chat.mockResolvedValue(response(answer));
    const result = await moderate(request());
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ approved: 0, rejected: 0, pending: 1 });
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.chat).toHaveBeenCalledTimes(2);
  });

  it.each([[503, 2], [429, 2], [400, 1], [401, 1], [403, 1]])('falha fechada com HTTP %i após %i chamada(s)', async (status, calls) => {
    mocks.chat.mockRejectedValue(Object.assign(new Error('private-provider-detail'), { status }));
    const result = await moderate(request());
    expect(result.status).toBe(503);
    expect(await result.text()).not.toContain('private-provider-detail');
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.chat).toHaveBeenCalledTimes(calls);
  });

  it.each([['RELEVANTE', 'aprovado'], ['IRRELEVANTE', 'rejeitado']])('persiste somente a decisão explícita %s', async (answer, status) => {
    mocks.chat.mockResolvedValueOnce(response('inválida')).mockResolvedValueOnce(response(answer));
    const result = await moderate(request());
    expect(result.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ status });
    expect(mocks.chat.mock.calls.map(([params]) => params.model)).toEqual(['primary', 'fallback']);
    expect(await result.json()).toMatchObject({ reviewed: 1, approved: Number(status === 'aprovado'), rejected: Number(status === 'rejeitado') });
  });

  it('respeita a decisão manual feita durante a análise', async () => {
    mocks.chat.mockResolvedValueOnce(response('RELEVANTE'));
    const eq = vi.fn(() => ({ select: async () => ({ data: [], error: null }) }));
    mocks.save.mockReturnValue({ in: () => ({ eq }) });
    const result = await moderate(request());
    expect(eq).toHaveBeenCalledExactlyOnceWith('status', 'pendente');
    expect(await result.json()).toMatchObject({ approved: 0, rejected: 0 });
  });

  it('não anuncia aprovação quando a gravação falha', async () => {
    mocks.chat.mockResolvedValue(response('RELEVANTE'));
    mocks.save.mockReturnValue({ in: () => ({ eq: () => ({ select: async () => ({ error: { code: 'unavailable' } }) }) }) });
    const result = await moderate(request());
    expect(result.status).toBe(503);
    expect(await result.json()).toMatchObject({ approved: 0 });
  });

  it('não inicia a moderação sem autorização ou configuração do provedor', async () => {
    mocks.authorize.mockResolvedValueOnce({ authorized: false, status: 403 });
    expect((await moderate(request())).status).toBe(403);
    expect(mocks.providers).not.toHaveBeenCalled();
    mocks.providers.mockRejectedValueOnce(new Error('missing'));
    expect((await moderate(request())).status).toBe(503);
    expect(mocks.chat).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

describe('orçamento de IA das notícias', () => {
  it('não grava destaques inventados, repetidos ou inválidos', async () => {
    mocks.client.mockReturnValue(database([], [article]));
    mocks.chat.mockResolvedValueOnce(response('{"destaques":["f6d62c2b-843d-4f44-b421-65dbdfe05cf8"]}'))
      .mockResolvedValueOnce(response(JSON.stringify({ destaques: [article.id, article.id] })));
    await expect(refreshHighlights({ force: true })).rejects.toThrow();
    expect(mocks.chat).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('permite recuperar destaques após JSON inválido', async () => {
    mocks.client.mockReturnValue(database([], [article]));
    mocks.chat.mockResolvedValueOnce(response('{')).mockResolvedValueOnce(response(JSON.stringify({ destaques: [article.id] })));
    await expect(refreshHighlights({ force: true })).resolves.toMatchObject({ refreshed: true, provider: 'fallback' });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('replace_news_highlights', { p_ids: [article.id] });
  });

  it('não multiplica tentativas do resumo nem repete uma recusa definitiva', async () => {
    mocks.chat.mockResolvedValue(response(''));
    expect((await summarize(request())).status).toBe(503);
    expect(mocks.chat).toHaveBeenCalledTimes(2);
    mocks.chat.mockRejectedValue({ status: 401 });
    expect((await summarize(request())).status).toBe(503);
    expect(mocks.chat).toHaveBeenCalledTimes(3);
  });

  it('não solicita fallback após cancelamento do resumo', async () => {
    const controller = new AbortController();
    mocks.chat.mockImplementationOnce(async () => { controller.abort(); throw { status: 503 }; });
    const result = await summarize(request(controller.signal));
    expect(result.ok).toBe(false);
    expect(mocks.chat).toHaveBeenCalledTimes(1);
  });
});

it('interrompe o lote em uma falha de autenticação do provedor e preserva decisões anteriores', async () => {
  const items = [article, { ...article, id: crypto.randomUUID() }, { ...article, id: crypto.randomUUID() }];
  mocks.client.mockReturnValue(database(items));
  mocks.chat.mockResolvedValueOnce(response('IRRELEVANTE')).mockRejectedValue({ status: 401 });
  const result = await moderate(request());
  expect(await result.json()).toMatchObject({ reviewed: 1, rejected: 1, pending: 2 });
  expect(mocks.chat).toHaveBeenCalledTimes(2);
  expect(mocks.save).toHaveBeenCalledExactlyOnceWith({ status: 'rejeitado' });
});

it('descarta respostas truncadas e cancela a moderação antes de salvar', async () => {
  const controller = new AbortController();
  mocks.chat.mockResolvedValueOnce({ choices: [{ message: { content: 'RELEVANTE' }, finish_reason: 'length' }] })
    .mockImplementationOnce(async () => { controller.abort(); return response('RELEVANTE'); });
  const result = await moderate(request(controller.signal));
  expect(result.ok).toBe(false);
  expect(mocks.chat).toHaveBeenCalledTimes(2);
  expect(mocks.save).not.toHaveBeenCalled();
});
