-- Newer local Supabase images omit the original default Data API grants.
-- Only the server role needs table access. RPC grants come from the migrations.
grant select, insert, update, delete on
  public.admin_audit_log, public.analytics_events, public.cached_themes,
  public.configuracoes, public.donation_checkouts, public.essay_results,
  public.essay_submissions, public.generated_questions, public.noticias,
  public.quiz_attempt_questions, public.quiz_attempts, public.quiz_results,
  public.rate_limits, public.stripe_webhook_events, public.subscription_events,
  public.subscriptions, public.user_profiles, public.user_statistics
to service_role;
