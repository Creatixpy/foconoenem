'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { Analytics } from '@vercel/analytics/react';
import { SpeedInsights } from '@vercel/speed-insights/react';

type CookiePreferences = {
  version: 1;
  necessary: true;
  analytics: boolean;
  updatedAt: string;
};

const STORAGE_KEY = 'fne.cookie-preferences.v1';

function buildPreferences(analytics: boolean): CookiePreferences {
  return {
    version: 1,
    necessary: true,
    analytics,
    updatedAt: new Date().toISOString(),
  };
}

function readPreferences(): CookiePreferences | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (!stored) return null;

    const parsed = JSON.parse(stored) as Partial<CookiePreferences>;
    if (parsed.version !== 1 || parsed.necessary !== true || typeof parsed.analytics !== 'boolean') {
      return null;
    }

    return {
      version: 1,
      necessary: true,
      analytics: parsed.analytics,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return null;
  }
}

function persistPreferences(preferences: CookiePreferences) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
    return true;
  } catch {
    return false;
  }
}

function getAnalyticsPreference() {
  return readPreferences()?.analytics ?? null;
}

function subscribeToConsentChanges(callback: () => void) {
  const notify = () => callback();

  window.addEventListener('storage', notify);
  window.addEventListener('fne:cookie-consent-updated', notify);

  return () => {
    window.removeEventListener('storage', notify);
    window.removeEventListener('fne:cookie-consent-updated', notify);
  };
}

type ConsentAwareTelemetryProps = {
  enabled: boolean;
};

export default function ConsentAwareTelemetry({ enabled }: ConsentAwareTelemetryProps) {
  // During hydration neither the banner nor optional scripts can know the
  // browser's saved choice. Only show the banner once we know it is absent.
  const preference = useSyncExternalStore<boolean | null | undefined>(
    subscribeToConsentChanges, getAnalyticsPreference, () => undefined
  );
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const [analyticsDraft, setAnalyticsDraft] = useState(false);
  const [fallbackPreferences, setFallbackPreferences] = useState<CookiePreferences | null>(null);
  const storageFailed = useRef(false);

  // Vercel scripts can stay loaded after the preference panel is closed.
  // Check again on dispatch, including after revocation in another tab.
  const beforeSend = useCallback(<T extends { url: string; route?: string }>(event: T): T | null => {
    if (storageFailed.current || !readPreferences()?.analytics) return null;
    try {
      const url = new URL(event.url, window.location.origin);
      if (url.origin !== window.location.origin || /^\/(auth|reset-password|resultados)(\/|$)/.test(url.pathname)) {
        return null;
      }
      return {
        ...event,
        url: url.origin + url.pathname,
        ...(event.route && { route: event.route.split(/[?#]/, 1)[0] }),
      };
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    const openPreferences = () => {
      const current = fallbackPreferences ?? readPreferences();
      setAnalyticsDraft(current?.analytics ?? false);
      setIsPanelOpen(true);
    };

    window.addEventListener('fne:open-cookie-preferences', openPreferences);
    return () => window.removeEventListener('fne:open-cookie-preferences', openPreferences);
  }, [fallbackPreferences]);

  function savePreferences(analytics: boolean) {
    const nextPreferences = buildPreferences(analytics);
    const persisted = persistPreferences(nextPreferences);
    storageFailed.current = !persisted;
    setFallbackPreferences(persisted ? null : nextPreferences);
    window.dispatchEvent(new Event('fne:cookie-consent-updated'));
    setAnalyticsDraft(analytics);
    setIsPanelOpen(false);
  }

  const analyticsAllowed = enabled && !fallbackPreferences && preference === true;
  const shouldShowPanel = isPanelOpen || (!fallbackPreferences && preference === null);

  return (
    <>
      {analyticsAllowed && (
        <>
          <SpeedInsights debug={false} beforeSend={beforeSend} />
          <Analytics debug={false} mode="production" beforeSend={beforeSend} />
        </>
      )}

      {shouldShowPanel && (
        <div
          className="fixed inset-x-0 bottom-3 z-50 px-3 sm:bottom-5 sm:px-5"
          role="region"
          aria-labelledby="cookie-consent-title"
        >
          <div className="mx-auto w-full max-w-5xl overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-2xl ring-1 ring-white/5 backdrop-blur-md">
            <div className="h-1 bg-[linear-gradient(90deg,var(--brand),var(--ai),var(--warning))]" />

            <div className="grid gap-4 p-4 sm:p-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-center">
              <div className="flex gap-3">
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--brand-soft)] text-(--brand-text)"
                >
                  <span className="h-3 w-5 -rotate-45 border-b-2 border-l-2 border-current" />
                </span>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 id="cookie-consent-title" className="text-base font-semibold text-[var(--text)]">
                      Preferências de cookies
                    </h2>
                    <span className="rounded-full border border-[var(--brand)]/20 bg-[var(--brand-soft)] px-2.5 py-1 text-xs font-medium text-(--brand-text)">
                      Essenciais ativos
                    </span>
                  </div>
                  <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--text-2)]">
                    Usamos cookies de sessão e segurança. Métricas opcionais só carregam se você permitir.
                  </p>
                  <Link
                    href="/privacidade"
                    className="mt-2 inline-flex text-sm font-medium text-(--brand-text) transition-colors hover:text-(--brand-text-hover)"
                  >
                    Ver Política de Privacidade
                  </Link>
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)]/80 p-3">
                <label className="flex cursor-pointer items-center justify-between gap-4">
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-[var(--text)]">Métricas opcionais</span>
                    <span className="mt-1 block text-xs leading-relaxed text-[var(--text-3)]">
                      Vercel Analytics e Speed Insights
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    className="peer sr-only"
                    checked={analyticsDraft}
                    onChange={(event) => setAnalyticsDraft(event.target.checked)}
                  />
                  <span className="relative inline-flex h-6 w-11 shrink-0 rounded-full bg-[var(--border-strong)] transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-5 after:w-5 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-checked:bg-[var(--brand)] peer-checked:after:translate-x-5 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--brand)]" />
                </label>

                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-1">
                  <button
                    type="button"
                    className="rounded-lg bg-[var(--brand)] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-[var(--brand-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]"
                    onClick={() => savePreferences(true)}
                  >
                    Aceitar métricas
                  </button>
                  <button
                    type="button"
                    className="rounded-lg border border-[var(--border)] px-4 py-2.5 text-sm font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]"
                    onClick={() => savePreferences(analyticsDraft)}
                  >
                    Salvar escolha
                  </button>
                  <button
                    type="button"
                    className="rounded-lg px-4 py-2.5 text-sm font-semibold text-[var(--text-2)] transition-colors hover:bg-[var(--surface-2)] hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand)]"
                    onClick={() => savePreferences(false)}
                  >
                    Recusar
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
