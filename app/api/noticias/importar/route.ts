import { NextRequest, NextResponse } from 'next/server';
import { revalidateTag } from 'next/cache';
import { authorizeAdmin, logAdminAction } from '@/lib/server/admin-auth';
import { createAdminClient } from '@/lib/db/server';
import {
  fetchNewsApiArticles,
  mapArticleToRecord,
  dedupeBySlug,
  findExistingSlugs,
  insertNewsRecords,
  type NewsApiArticle,
} from '@/lib/server/news-import';
import { ensureTrustedOrigin } from '@/lib/server/request-origin';

const NEWS_API_ENDPOINT = 'https://newsapi.org/v2/everything';
const NEWSAPI_TIMEOUT_MS = 30_000;

const KEYWORDS = ['enem', 'educação', 'educacao', 'vestibular', 'inep', 'mec'];

export async function POST(request: NextRequest) {
  const originError = ensureTrustedOrigin(request, { allowMissingOriginForAuthHeader: true });
  if (originError) {
    return originError;
  }

  const authResult = await authorizeAdmin(request);

  if (!authResult.authorized) {
    return NextResponse.json(
      { error: 'Acesso não autorizado.' },
      { status: authResult.status ?? 401 }
    );
  }

  const apiKey = process.env.NEWSAPI_API_KEY ?? process.env.NEWSAPI_KEY;

  if (!apiKey) {
    return NextResponse.json(
      { error: 'Chave da NewsAPI não configurada.' },
      { status: 500 }
    );
  }

  let articles: NewsApiArticle[];
  try {
    articles = await fetchNewsApiArticles({
      apiKey,
      keywords: KEYWORDS,
      endpoint: NEWS_API_ENDPOINT,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(NEWSAPI_TIMEOUT_MS)]),
    });
  } catch {
    console.error('Falha ao consultar a NewsAPI.');
    return NextResponse.json(
      { error: 'Não foi possível consultar a NewsAPI no momento.' },
      { status: 502 }
    );
  }

  const mappedRecords = articles
    .map(mapArticleToRecord)
    .filter((record): record is NonNullable<ReturnType<typeof mapArticleToRecord>> => Boolean(record?.titulo && record?.slug));

  const supabaseAdmin = createAdminClient();

  if (!supabaseAdmin) {
    return NextResponse.json(
      { error: 'Serviço indisponível.' },
      { status: 500 }
    );
  }

  const uniqueRecords = dedupeBySlug(mappedRecords);

  if (uniqueRecords.length === 0) {
    return NextResponse.json({
      imported: 0,
      skipped: articles.length,
      message: 'Nenhuma notícia válida encontrada.',
    });
  }

  let insertedCount: number;
  let skipped: number;
  try {
    const existingSlugs = await findExistingSlugs(
      supabaseAdmin, uniqueRecords.map((record) => record.slug), request.signal
    );
    const freshRecords = uniqueRecords.filter((record) => !existingSlugs.has(record.slug));
    skipped = uniqueRecords.length - freshRecords.length;

    if (freshRecords.length === 0) {
      return NextResponse.json({
        imported: 0,
        skipped,
        message: 'Todas as notícias já estão cadastradas.',
      });
    }

    insertedCount = await insertNewsRecords(supabaseAdmin, freshRecords, request.signal);
  } catch {
    if (request.signal.aborted) return NextResponse.json({ error: 'Operação cancelada.' }, { status: 499 });
    console.error('Erro ao verificar ou inserir notícias.');
    return NextResponse.json(
      { error: 'Falha ao salvar notícias.' },
      { status: 500 }
    );
  }

  const adminEmail = authResult.user.email ?? null;
  await logAdminAction(supabaseAdmin, {
    adminEmail,
    action: 'news_import',
    details: {
      imported: insertedCount,
      skipped,
      totalConsulta: articles.length,
    },
  });
  revalidateTag('public-noticias', 'max');

  return NextResponse.json({
    imported: insertedCount,
    skipped,
    totalConsulta: articles.length,
    details: { mode: authResult.mode },
  });
}
