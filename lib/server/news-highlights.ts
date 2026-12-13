import 'server-only';

import { revalidateTag } from 'next/cache';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { completionText, InvalidAiOutput } from '@/lib/ai/groq';
import { withGroqRetry } from '@/lib/ai/retry';
import { parseStructuredJson } from '@/lib/server/ai/structured';
import { logAdminAction } from '@/lib/server/admin-auth';
import { withTimeout } from '@/lib/db/query';
import { createAdminClient } from '@/lib/db/server';
import type { Database } from '@/types/supabase';

const HIGHLIGHTS_LIMIT = 5;
const HIGHLIGHTS_REFRESH_HOURS = 24;
const MAX_NEWS_FOR_HIGHLIGHTS = 100;
const highlightsSchema = z.strictObject({
  destaques: z.array(z.uuid()).min(1).max(HIGHLIGHTS_LIMIT),
});
const LAST_HIGHLIGHTS_UPDATE_KEY = 'ultima_atualizacao_destaques';

type NoticiaResumo = {
  id: string;
  titulo: string;
  resumo: string | null;
  data: string | null;
  tags: string[] | null;
};

export type HighlightsStatus = {
  ultimaAtualizacao: string | null;
  proxima: string | null;
  status: 'never' | 'pending' | 'updated';
};

async function getLastUpdate(client: SupabaseClient<Database>) {
  const { data, error } = await withTimeout((signal) => client
    .from('configuracoes')
    .select('valor')
    .eq('chave', LAST_HIGHLIGHTS_UPDATE_KEY)
    .abortSignal(signal)
    .maybeSingle());

  if (error && error.code !== 'PGRST116') {
    throw error;
  }

  if (!data?.valor) {
    return null;
  }

  const date = new Date(data.valor);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function getHighlightsCount(client: SupabaseClient<Database>) {
  const { count, error } = await withTimeout((signal) => client
    .from('noticias')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'aprovado')
    .eq('destaque', true)
    .abortSignal(signal));

  if (error) {
    throw error;
  }

  return count ?? 0;
}

async function selectHighlightsWithGroq(noticias: NoticiaResumo[], signal?: AbortSignal) {
  const eligible = new Set(noticias.map(({ id }) => id));
  const prompt = `
Analise as seguintes notícias e selecione no máximo ${HIGHLIGHTS_LIMIT} para destaque na página inicial de um site educacional focado no ENEM.
Escolha notícias atuais e mais úteis para estudantes, considerando impacto educacional, relevância prática e interesse geral.

Notícias para análise:
${JSON.stringify(noticias)}

Responda APENAS em JSON:
{
  "destaques": ["id1", "id2", "id3"]
}`;

  const { result, provider } = await withGroqRetry('news-highlights', async ({ client, model }) => {
    const response = await client.chat.completions.create({
      messages: [{ role: 'user', content: prompt }],
      model,
      temperature: 0.3,
      max_completion_tokens: 1200,
      top_p: 1,
      stream: false,
      response_format: { type: 'json_object' },
    }, { signal });
    const parsed = parseStructuredJson(highlightsSchema, completionText(response));
    if (!parsed.success) throw new InvalidAiOutput('Formato de destaques inválido.');
    const ids = parsed.data.destaques;
    if (new Set(ids).size !== ids.length || !ids.every((id) => eligible.has(id))) {
      throw new InvalidAiOutput('Seleção de destaques inválida.');
    }
    return ids;
  }, { signal }).catch(() => {
    throw new Error('Não foi possível selecionar destaques.');
  });
  return { destaques: result, provider };
}

export async function getHighlightsStatus(client?: SupabaseClient<Database> | null): Promise<HighlightsStatus> {
  const resolvedClient = client ?? createAdminClient();
  if (!resolvedClient) {
    return {
      ultimaAtualizacao: null,
      proxima: null,
      status: 'never',
    };
  }

  try {
    const [lastUpdate, highlightsCount] = await Promise.all([
      getLastUpdate(resolvedClient),
      getHighlightsCount(resolvedClient),
    ]);

    if (!lastUpdate) {
      return {
        ultimaAtualizacao: null,
        proxima: null,
        status: 'never',
      };
    }

    const nextUpdate = new Date(lastUpdate.getTime() + HIGHLIGHTS_REFRESH_HOURS * 60 * 60 * 1000);
    const stale = Date.now() > nextUpdate.getTime();

    return {
      ultimaAtualizacao: lastUpdate.toISOString(),
      proxima: nextUpdate.toISOString(),
      status: stale || highlightsCount === 0 ? 'pending' : 'updated',
    };
  } catch (error) {
    console.error('Erro ao consultar status dos destaques:', error);
    return {
      ultimaAtualizacao: null,
      proxima: null,
      status: 'never',
    };
  }
}

async function shouldRefreshHighlights(client: SupabaseClient<Database>, force: boolean) {
  if (force) {
    return true;
  }

  const [lastUpdate, highlightsCount] = await Promise.all([
    getLastUpdate(client),
    getHighlightsCount(client),
  ]);

  if (highlightsCount === 0 || !lastUpdate) {
    return true;
  }

  return Date.now() - lastUpdate.getTime() >= HIGHLIGHTS_REFRESH_HOURS * 60 * 60 * 1000;
}

export async function refreshHighlights(options: {
  force?: boolean;
  signal?: AbortSignal;
  adminEmail?: string | null;
  client?: SupabaseClient<Database> | null;
} = {}) {
  const { force = false, adminEmail = 'system', client } = options;
  const resolvedClient = client ?? createAdminClient();

  if (!resolvedClient) {
    return {
      refreshed: false,
      reason: 'admin_client_unavailable',
    };
  }

  const needsRefresh = await shouldRefreshHighlights(resolvedClient, force);
  if (!needsRefresh) {
    return {
      refreshed: false,
      reason: 'up_to_date',
    };
  }

  const limitDate = new Date();
  limitDate.setDate(limitDate.getDate() - 30);

  const { data: noticias, error } = await withTimeout((signal) => resolvedClient
    .from('noticias')
    .select('id, titulo, resumo, data_publicacao, tags')
    .eq('status', 'aprovado')
    .gte('data_publicacao', limitDate.toISOString())
    .order('data_publicacao', { ascending: false })
    .limit(MAX_NEWS_FOR_HIGHLIGHTS)
    .abortSignal(signal), 'default', options.signal);

  if (error) {
    throw new Error(`Erro ao buscar notícias para destaque: ${error.message}`);
  }

  if (!noticias || noticias.length === 0) {
    return {
      refreshed: false,
      reason: 'no_approved_news',
    };
  }

  const { destaques, provider } = await selectHighlightsWithGroq(
    noticias.map((noticia) => ({
      id: noticia.id,
      titulo: noticia.titulo,
      resumo: noticia.resumo,
      data: noticia.data_publicacao,
      tags: noticia.tags,
    })), options.signal
  );

  options.signal?.throwIfAborted();
  const { error: updateError } = await resolvedClient.rpc('replace_news_highlights', {
    p_ids: destaques,
  });

  if (updateError) {
    throw new Error(`Erro ao substituir destaques: ${updateError.message}`);
  }

  await logAdminAction(resolvedClient, {
    adminEmail,
    action: 'highlights_update',
    details: {
      provider,
      destaques,
      mode: force ? 'forced' : 'local_on_demand',
    },
  });
  revalidateTag('public-noticias', 'max');

  return {
    refreshed: true,
    highlights: destaques,
    provider,
  };
}

export async function refreshHighlightsIfDue(signal?: AbortSignal) {
  try {
    return await refreshHighlights({ signal });
  } catch (error) {
    console.error('Erro ao atualizar destaques localmente:', error);
    return {
      refreshed: false,
      reason: 'refresh_failed',
    };
  }
}
