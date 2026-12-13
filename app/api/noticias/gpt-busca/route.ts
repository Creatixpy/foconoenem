import { NextRequest, NextResponse } from 'next/server';
import { completionText } from '@/lib/ai/groq';
import { withGroqRetry } from '@/lib/ai/retry';
import { searchNoticias as searchNoticiasAprovadas } from '@/lib/server/noticias';
import { checkRateLimit } from '@/lib/server/rate-limit';
import { ensureTrustedOrigin } from '@/lib/server/request-origin';

const MAX_CONTEXT_ARTICLES = 6;

type SearchArticle = Awaited<ReturnType<typeof searchNoticiasAprovadas>>[number];

function stripHtml(value: string | null | undefined): string {
  if (!value) {
    return '';
  }

  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatArticleForPrompt(article: SearchArticle): string {
  const publicationDate = new Date(article.data_publicacao).toLocaleDateString('pt-BR');
  const summary = stripHtml(article.resumo).slice(0, 280);
  const content = stripHtml(article.conteudo).slice(0, 500);

  return [
    `Título: ${article.titulo}`,
    `Data: ${publicationDate}`,
    article.fonte_url ? `Fonte: ${article.fonte_url}` : 'Fonte: não informada',
    summary ? `Resumo: ${summary}` : null,
    content ? `Trecho: ${content}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}

async function loadArticlesForQuery(query: string): Promise<SearchArticle[]> {
  return searchNoticiasAprovadas(query, MAX_CONTEXT_ARTICLES);
}

export async function POST(request: NextRequest) {
  try {
    const originError = ensureTrustedOrigin(request);
    if (originError) {
      return originError;
    }

    const forwardedFor = request.headers.get('x-forwarded-for');
    const ip = forwardedFor?.split(',')[0].trim() ?? request.headers.get('x-real-ip') ?? 'unknown';
    const rateResult = await checkRateLimit(ip, '/api/noticias/gpt-busca', 5, 1);

    if (!rateResult.allowed) {
      return NextResponse.json(
        {
          error: 'Muitas requisições',
          message: `Limite de buscas atingido. Tente novamente após ${rateResult.resetAt.toISOString()}.`,
          resetAt: rateResult.resetAt.toISOString(),
        },
        { status: 429 }
      );
    }

    const { termo } = await request.json();
    if (!termo || typeof termo !== 'string') {
      return NextResponse.json({ error: 'Termo de busca não fornecido' }, { status: 400 });
    }

    const sanitizedTermo = termo.trim().slice(0, 200);
    if (sanitizedTermo.length < 2) {
      return NextResponse.json({ error: 'Termo de busca muito curto' }, { status: 400 });
    }

    const articles = await loadArticlesForQuery(sanitizedTermo);
    if (articles.length === 0) {
      return NextResponse.json(
        {
          error: 'Nenhuma notícia aprovada encontrada para esse tema no momento.',
        },
        { status: 404 }
      );
    }

    const articleContext = articles.map(formatArticleForPrompt).join('\n\n---\n\n');

    const prompt = `Você é um assistente da AprovIA.

Use exclusivamente as notícias fornecidas abaixo para responder à pergunta do usuário.
Não invente fatos, não diga que pesquisou na web e não mencione fontes que não estejam no contexto.
Quando citar informação temporal, mencione datas concretas em formato brasileiro.
Se as notícias não forem suficientes para responder tudo, diga isso explicitamente.

Pergunta do usuário: "${sanitizedTermo}"

Notícias disponíveis:
${articleContext}

Responda em português do Brasil, com linguagem clara para estudantes, em até 6 parágrafos curtos.`;

    try {
      const { result, provider } = await withGroqRetry('news-summary', async ({ client, model }) => {
        const completion = await client.chat.completions.create({
          messages: [{ role: 'user', content: prompt }],
          model,
          temperature: 0.3,
          max_completion_tokens: 2048,
          top_p: 1,
          stream: false,
        }, { signal: request.signal });
        return { noticias: completionText(completion), modelo: model };
      }, { signal: request.signal });

      return NextResponse.json({
        ...result,
        provider,
        fontes: articles.map(({ titulo, slug, data_publicacao, fonte_url }) => ({
          titulo, slug, data_publicacao, fonte_url,
        })),
      });
    } catch {
      return NextResponse.json(
        { error: 'Não foi possível gerar o resumo das notícias agora.' },
        { status: request.signal.aborted ? 499 : 503 }
      );
    }
  } catch {
    return NextResponse.json({ error: 'Erro ao processar a solicitação de resumo de notícias.' }, { status: 500 });
  }
}
