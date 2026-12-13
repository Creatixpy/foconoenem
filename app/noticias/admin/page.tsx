'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { motion } from 'motion/react';
import AuthProviders from '@/app/auth-providers';
import { createLatestRequest } from '@/lib/client/latest-request';
import { useAuth } from '@/lib/auth/context';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
interface ImportResult {
  imported: number;
  skipped: number;
  totalConsulta: number;
}

interface ModerateResult {
  reviewed: number;
  pending?: number;
  approved: number;
  rejected: number;
  highlightsRefreshed?: boolean;
}

interface StatusResult {
  ultimaAtualizacao: string | null;
  proxima: string | null;
  status: 'never' | 'pending' | 'updated';
}

interface NoticiaRow {
  id: string;
  titulo: string;
  slug: string;
  data_publicacao: string;
  destaque: boolean;
  tags: string[];
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function AdminNoticiasPageContent() {
  const auth = useAuth();
  return <NewsAdministration key={auth.user?.id} auth={auth} />;
}

function NewsAdministration({ auth }: { auth: ReturnType<typeof useAuth> }) {
  const router = useRouter();
  const { user, loading: authLoading, initialized } = auth;
  const [authorized, setAuthorized] = useState(false);
  const [authChecking, setAuthChecking] = useState(true);

  // Data
  const [noticias, setNoticias] = useState<NoticiaRow[]>([]);
  const [noticiasLoading, setNoticiasLoading] = useState(true);
  const [statusData, setStatusData] = useState<StatusResult | null>(null);

  // Actions
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [moderating, setModerating] = useState(false);
  const [moderateResult, setModerateResult] = useState<ModerateResult | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Auth guard
  useEffect(() => {
    if (initialized && !authLoading && !user) {
      router.replace('/login');
    }
  }, [initialized, authLoading, user, router]);

  // Check admin authorization
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch('/api/noticias/admin/status', { cache: 'no-store', signal: controller.signal });
        if (res.ok) {
          const data = await res.json();
          if (!controller.signal.aborted) setAuthorized(data.authorized === true);
        }
      } catch { /* ignore */ }
      if (!controller.signal.aborted) setAuthChecking(false);
    })();
    return () => controller.abort();
  }, [userId]);

  const [requests] = useState(createLatestRequest);
  const fetchNoticias = useCallback(() => {
    const request = requests.begin();
    return fetch('/api/noticias?limit=50&offset=0', { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (request.isCurrent()) setNoticias(data.noticias ?? []);
      })
      .catch(() => {
        if (request.isCurrent()) setActionError('Não foi possível atualizar a lista de notícias.');
      })
      .finally(() => {
        if (!request.isCurrent()) return;
        setNoticiasLoading(false);
        request.finish();
      });
  }, [requests]);

  const [statusRequests] = useState(createLatestRequest);
  const fetchStatus = useCallback(() => {
    const request = statusRequests.begin();
    return fetch('/api/noticias/destaques/status', { signal: request.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) return;
        const status = await response.json();
        if (request.isCurrent()) setStatusData(status);
      })
      .catch(() => { /* The news list is still usable without the highlight timestamp. */ })
      .finally(request.finish);
  }, [statusRequests]);

  useEffect(() => {
    if (authorized) {
      void fetchNoticias();
      void fetchStatus();
    }
    return () => { requests.cancel(); statusRequests.cancel(); };
  }, [authorized, fetchNoticias, fetchStatus, requests, statusRequests]);

  // Import handler
  const handleImport = async () => {
    setImporting(true);
    setImportResult(null);
    setActionError(null);
    try {
      const res = await fetch('/api/noticias/importar', { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Erro ${res.status}`);
      }
      setImportResult(await res.json());
      setNoticiasLoading(true);
      void fetchNoticias();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao importar');
    }
    setImporting(false);
  };

  // Moderate handler
  const handleModerate = async () => {
    setModerating(true);
    setModerateResult(null);
    setActionError(null);
    try {
      const res = await fetch('/api/noticias/admin/moderar', { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Erro ${res.status}`);
      }
      setModerateResult(await res.json());
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao moderar');
    }
    setNoticiasLoading(true);
    void fetchNoticias();
    void fetchStatus();
    setModerating(false);
  };

  // Loading / auth states
  if (authLoading || !initialized || authChecking) {
    return (
      <div className="max-w-5xl mx-auto px-4 py-12 animate-pulse space-y-6">
        <div className="h-8 w-48 rounded bg-[var(--surface)]" />
        <div className="grid grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-24 rounded-xl bg-[var(--surface)]" />
          ))}
        </div>
        <div className="h-96 rounded-xl bg-[var(--surface)]" />
      </div>
    );
  }

  if (!authorized) {
    return (
      <div className="max-w-md mx-auto px-4 py-20 text-center">
        <div className="w-14 h-14 rounded-full bg-[var(--danger)]/10 flex items-center justify-center mx-auto mb-4">
          <svg className="w-7 h-7 text-[var(--danger)]" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
          </svg>
        </div>
        <h2 className="text-lg font-bold text-[var(--text)] mb-2">Acesso restrito</h2>
        <p className="text-sm text-[var(--text-3)]">Você não tem permissão para acessar esta página.</p>
      </div>
    );
  }

  const formatDate = (d: string) => {
    try {
      return new Date(d).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    } catch { return d; }
  };

  return (
    <div className="min-h-[80vh] pb-20">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-10">
        {/* header */}
        <motion.div
          className="mb-8 space-y-2"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
        >
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] text-xs text-[var(--text-3)]">
            <span className="text-[var(--warning)]">⚡</span>
            Admin
          </div>
          <h1 className="text-2xl font-bold text-[var(--text)]">Gerenciar Notícias</h1>
        </motion.div>

        {/* stats cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-8">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <p className="text-xs text-[var(--text-3)] mb-1">Total de notícias</p>
            <p className="text-2xl font-bold text-[var(--text)]">{noticias.length}</p>
          </div>
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <p className="text-xs text-[var(--text-3)] mb-1">Destaques</p>
            <p className="text-2xl font-bold text-(--brand-text)">
              {noticias.filter((n) => n.destaque).length}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <p className="text-xs text-[var(--text-3)] mb-1">Status atualização</p>
            <p className="text-sm font-medium">
              {statusData ? (
                <span className={
                  statusData.status === 'updated' ? 'text-[var(--success)]' :
                  statusData.status === 'pending' ? 'text-[var(--warning)]' :
                  'text-[var(--text-3)]'
                }>
                  {statusData.status === 'updated' ? '✓ Atualizado' :
                   statusData.status === 'pending' ? '⏳ Pendente' :
                   'Nunca atualizado'}
                </span>
              ) : (
                <span className="text-[var(--text-3)]">—</span>
              )}
            </p>
          </div>
        </div>

        {/* action buttons */}
        <div className="flex flex-wrap gap-3 mb-6">
          <button
            onClick={handleImport}
            disabled={importing}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[var(--brand)] text-white text-sm font-medium hover:bg-[var(--brand-hover)] transition-colors disabled:opacity-50 cursor-pointer"
          >
            {importing ? (
              <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
            ) : (
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
              </svg>
            )}
            {importing ? 'Importando...' : 'Importar da NewsAPI'}
          </button>

          <button
            onClick={handleModerate}
            disabled={moderating}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-[var(--border)] text-sm font-medium text-[var(--text-2)] hover:bg-[var(--surface)] transition-colors disabled:opacity-50 cursor-pointer"
          >
            {moderating ? (
              <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
            ) : (
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
              </svg>
            )}
            {moderating ? 'Moderando...' : 'Moderar com IA'}
          </button>
        </div>

        {/* action results */}
        {actionError && (
          <div className="mb-6 rounded-xl border border-[var(--danger)]/20 bg-[var(--danger)]/5 p-4 text-sm text-[var(--danger)]">
            {actionError}
          </div>
        )}
        {importResult && (
          <div className="mb-6 rounded-xl border border-[var(--success)]/20 bg-[var(--success)]/5 p-4 text-sm text-[var(--success)]">
            Importação concluída: {importResult.imported} importadas, {importResult.skipped} ignoradas de {importResult.totalConsulta} consultadas.
          </div>
        )}
        {moderateResult && (
          <div role="status" className="mb-6 rounded-xl border border-[var(--success)]/20 bg-[var(--success)]/5 p-4 text-sm text-[var(--success)]">
            Moderação: {moderateResult.reviewed} revisadas, {moderateResult.approved} aprovadas, {moderateResult.rejected} rejeitadas.
            {moderateResult.pending ? ` ${moderateResult.pending} ainda sem decisão. Tente novamente em instantes.` : ''}
            {moderateResult.highlightsRefreshed ? ' Destaques recalculados automaticamente.' : ''}
          </div>
        )}

        {/* news table */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
            <h2 className="text-sm font-bold text-[var(--text)]">Artigos ({noticias.length})</h2>
            <button
              onClick={fetchNoticias}
              className="text-xs text-[var(--text-3)] hover:text-(--brand-text-hover) transition-colors cursor-pointer"
            >
              Atualizar lista
            </button>
          </div>

          {noticiasLoading ? (
            <div className="p-4 space-y-3">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="h-10 rounded bg-[var(--surface)] animate-pulse" />
              ))}
            </div>
          ) : noticias.length === 0 ? (
            <div className="p-8 text-center text-sm text-[var(--text-3)]">
              Nenhuma notícia encontrada.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-[var(--border)] text-left">
                    <th className="px-4 py-2.5 font-medium text-xs text-[var(--text-3)] uppercase tracking-wider">Título</th>
                    <th className="px-4 py-2.5 font-medium text-xs text-[var(--text-3)] uppercase tracking-wider hidden sm:table-cell">Tags</th>
                    <th className="px-4 py-2.5 font-medium text-xs text-[var(--text-3)] uppercase tracking-wider hidden md:table-cell">Data</th>
                    <th className="px-4 py-2.5 font-medium text-xs text-[var(--text-3)] uppercase tracking-wider text-center">Destaque</th>
                  </tr>
                </thead>
                <tbody>
                  {noticias.map((n) => (
                    <tr key={n.id} className="border-b border-[var(--border)] last:border-b-0 hover:bg-[var(--surface)] transition-colors">
                      <td className="px-4 py-3">
                        <a
                          href={`/noticias/${n.slug}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-[var(--text)] hover:text-(--brand-text-hover) transition-colors line-clamp-1 max-w-xs block"
                        >
                          {n.titulo}
                        </a>
                      </td>
                      <td className="px-4 py-3 hidden sm:table-cell">
                        <div className="flex flex-wrap gap-1">
                          {n.tags.slice(0, 2).map((tag) => (
                            <span key={tag} className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--surface)] text-[var(--text-3)]">
                              {tag}
                            </span>
                          ))}
                          {n.tags.length > 2 && (
                            <span className="text-[10px] text-[var(--text-3)]">+{n.tags.length - 2}</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs text-[var(--text-3)] hidden md:table-cell whitespace-nowrap">
                        {formatDate(n.data_publicacao)}
                      </td>
                      <td className="px-4 py-3 text-center">
                        {n.destaque ? (
                          <span className="text-[var(--warning)]">★</span>
                        ) : (
                          <span className="text-[var(--text-3)] opacity-30">☆</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function AdminNoticiasPage() {
  return (
    <AuthProviders>
      <AdminNoticiasPageContent />
    </AuthProviders>
  );
}
