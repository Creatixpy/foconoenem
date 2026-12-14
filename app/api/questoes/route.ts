import { after, NextRequest, NextResponse } from 'next/server';
import { createQuizSchema, submitQuizSchema } from '@/lib/contracts/quiz';
import {
  QuizRepositoryError,
  submitQuizAttempt,
} from '@/lib/db/repositories/quizzes';
import { createAdminClient } from '@/lib/db/server';
import { resolveRequestUserFromCookies } from '@/lib/server/auth-request';
import {
  cleanupGeneratedQuestionsIfDue,
  cleanupQuizAttemptsIfDue,
} from '@/lib/server/local-maintenance';
import { getStudyAiRuntime, StudyAccessError } from '@/lib/server/study-access';
import { prepareQuiz } from '@/lib/server/quiz/service';
import { checkRateLimit } from '@/lib/server/rate-limit';
import { ensureTrustedOrigin } from '@/lib/server/request-origin';

export const runtime = 'nodejs';
// Leave time after the preparation deadline for returning errors and maintenance.
export const maxDuration = 300;
const PREPARATION_MS = 240_000;
const MAX_BODY_BYTES = 8_192;

function validationError(message: string) {
  return NextResponse.json({ error: 'invalid_request', message }, { status: 400 });
}

async function parseJson(request: NextRequest): Promise<unknown> {
  try {
    const reader = request.body?.getReader();
    if (!reader) return null;
    const body = new Uint8Array(MAX_BODY_BYTES);
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      body.set(value, size);
      size += value.length;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body.subarray(0, size)));
  } catch {
    return null;
  }
}

async function verifyFrequencyLimit(userId: string) {
  const rateResult = await checkRateLimit(userId, '/api/questoes', 5, 1);
  if (!rateResult.allowed) {
    return NextResponse.json(
      {
        error: 'rate_limit_exceeded',
        message: 'Limite de simulados atingido. Tente novamente mais tarde.',
        resetAt: rateResult.resetAt.toISOString(),
      },
      { status: 429 }
    );
  }

  return null;
}

async function prepare(request: NextRequest) {
  const originError = ensureTrustedOrigin(request);
  if (originError) return originError;

  const auth = await resolveRequestUserFromCookies();
  if ('error' in auth) return auth.error;

  const parsed = createQuizSchema.safeParse(await parseJson(request));
  if (!parsed.success) {
    return validationError(parsed.error.issues[0]?.message ?? 'Payload inválido.');
  }

  const availabilityError = await verifyFrequencyLimit(auth.userId);
  if (availabilityError) return availabilityError;

  const adminClient = createAdminClient();
  if (!adminClient) {
    return NextResponse.json({ error: 'database_unavailable' }, { status: 503 });
  }

  try {
    after(async () => {
      await Promise.all([
        cleanupQuizAttemptsIfDue(),
        cleanupGeneratedQuestionsIfDue(),
      ]);
    });
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(PREPARATION_MS)]);
    const quiz = await prepareQuiz(adminClient, () => getStudyAiRuntime(auth.userId, signal), {
      signal,
      userId: auth.userId,
      requestId: parsed.data.requestId,
      disciplines: [...new Set(parsed.data.disciplines)],
    });

    return NextResponse.json(quiz, { status: 201 });
  } catch (error) {
    if (error instanceof StudyAccessError) {
      const { operatingInfo } = error;
      return NextResponse.json(
        {
          error: 'outside_operating_hours',
          message: operatingInfo.message,
          horarioFuncionamento: `${operatingInfo.opensAt} - ${operatingInfo.closesAt}`,
        },
        { status: 403 }
      );
    }
    const status = error instanceof QuizRepositoryError && error.kind === 'conflict' ? 409 : 503;
    if (status === 503 && !request.signal.aborted) console.error('Falha ao preparar simulado.');
    return NextResponse.json(
      {
        error: status === 409 ? 'request_conflict' : 'quiz_unavailable',
        message:
          status === 409
            ? 'Este identificador já foi usado com outro simulado.'
            : 'Não foi possível preparar o simulado agora. Tente novamente em instantes.',
      },
      { status }
    );
  }
}

async function submit(request: NextRequest) {
  const originError = ensureTrustedOrigin(request);
  if (originError) return originError;

  const auth = await resolveRequestUserFromCookies();
  if ('error' in auth) return auth.error;

  const parsed = submitQuizSchema.safeParse(await parseJson(request));
  if (!parsed.success) {
    return validationError(parsed.error.issues[0]?.message ?? 'Payload inválido.');
  }

  const adminClient = createAdminClient();
  if (!adminClient) {
    return NextResponse.json({ error: 'database_unavailable' }, { status: 503 });
  }

  try {
    const result = await submitQuizAttempt(adminClient, {
      attemptId: parsed.data.attemptId,
      userId: auth.userId,
      selectedAnswers: parsed.data.selectedAnswers,
    }, request.signal);
    return NextResponse.json({ result });
  } catch (error) {
    if (!(error instanceof QuizRepositoryError) || error.kind === 'database') {
      console.error('Falha ao finalizar simulado.');
    }
    if (error instanceof QuizRepositoryError) {
      const statusByKind = {
        not_found: 404,
        expired: 410,
        invalid: 400,
        conflict: 409,
        database: 503,
      } as const;
      return NextResponse.json(
        { error: `quiz_${error.kind}` },
        { status: statusByKind[error.kind] }
      );
    }
    return NextResponse.json({ error: 'quiz_unavailable' }, { status: 503 });
  }
}

function privateResponse(response: NextResponse) {
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export async function POST(request: NextRequest) {
  return privateResponse(await prepare(request));
}

export async function PATCH(request: NextRequest) {
  return privateResponse(await submit(request));
}
