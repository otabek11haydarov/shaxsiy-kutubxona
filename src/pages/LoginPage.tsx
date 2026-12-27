import React, { useState } from 'react';
import { GoogleLogin, CredentialResponse } from '@react-oauth/google';
import {
  AlertCircle,
  BookOpen,
  Loader2,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
} from 'lucide-react';
import { useLibraryStore } from '../hooks/useLibraryStore';
import { LanguageSwitcher, useI18n } from '../i18n/I18nContext';

export const LoginPage: React.FC = () => {
  const {
    theme,
    toggleTheme,
    loginWithGoogleCredential,
    authError,
    clearAuthError,
  } = useLibraryStore();
  const { t } = useI18n();

  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const googleClientId = (
    (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ?.VITE_GOOGLE_CLIENT_ID || ''
  ).trim();
  const isGoogleConfigured =
    Boolean(googleClientId) &&
    !googleClientId.includes('<your-') &&
    !googleClientId.includes('[YOUR-');

  const handleGoogleSuccess = async (response: CredentialResponse) => {
    clearAuthError();
    setLocalError(null);
    if (!response.credential) {
      setLocalError(t('login.googleWidgetFailed'));
      return;
    }
    setSubmitting(true);
    try {
      await loginWithGoogleCredential(response.credential);
    } finally {
      setSubmitting(false);
    }
  };

  const displayError = authError || localError;

  return (
    <div className="min-h-screen bg-app text-primary flex flex-col justify-between relative overflow-hidden">
      {/* Subtle ambient editorial glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 right-0 h-96 w-96 rounded-full bg-accent/10 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-40 -left-24 h-96 w-96 rounded-full bg-secondary/10 blur-3xl"
      />

      {/* Minimal Header */}
      <header className="relative z-10 mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-4 sm:px-6 py-5">
        <div className="flex items-center gap-3 min-w-0">
          <img
            src="/logo.png"
            alt={t('app.title')}
            className="h-10 w-10 shrink-0 rounded-xl border border-accent/30 object-cover shadow-sm"
          />
          <div className="min-w-0">
            <span className="font-serif text-lg font-bold tracking-tight text-primary block leading-none truncate">
              {t('app.title')}
            </span>
            <span className="text-[11px] text-muted truncate block">{t('app.subtitle')}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <LanguageSwitcher />
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? t('common.themeLight') : t('common.themeDark')}
            title={theme === 'dark' ? t('common.themeLight') : t('common.themeDark')}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-line bg-surface text-muted transition hover:border-accent/50 hover:text-accent"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Main Centered Editorial Card */}
      <main className="relative z-10 flex flex-1 items-center justify-center px-4 py-8">
        <div className="w-full max-w-md rounded-3xl border border-line bg-surface/95 p-7 sm:p-9 shadow-2xl backdrop-blur">
          <div className="text-center">
            <img
              src="/logo.png"
              alt={t('app.title')}
              className="mx-auto mb-5 h-16 w-16 rounded-2xl border border-accent/35 object-cover shadow-lg"
            />

            <p className="text-xs font-semibold uppercase tracking-widest text-accent">
              {t('login.kicker')}
            </p>
            <h1 className="mt-2 font-serif text-2xl sm:text-3xl font-bold text-primary">
              {t('login.title')}
            </h1>
            <p className="mt-2.5 text-sm text-muted leading-relaxed">
              {t('login.subtitle')}
            </p>
          </div>

          {/* Verified Gmail Notice */}
          <div className="mt-6 flex items-center gap-2.5 rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-xs sm:text-sm text-primary">
            <ShieldCheck className="h-4 w-4 shrink-0 text-accent" />
            <span className="font-medium">
              {t('login.gmailOnlyNotice')}
            </span>
          </div>

          {/* Error Banner */}
          {displayError && (
            <div
              role="alert"
              className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-500/35 bg-red-500/10 px-4 py-3 text-xs sm:text-sm text-red-500 dark:text-red-300"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{displayError}</span>
            </div>
          )}

          {/* Google Login Action */}
          <div className="mt-6 flex flex-col items-center">
            {submitting ? (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-line bg-elevated px-5 py-3 text-sm font-medium text-primary w-full">
                <Loader2 className="h-4 w-4 animate-spin text-accent" />
                <span>{t('login.verifying')}</span>
              </div>
            ) : isGoogleConfigured ? (
              <div className="flex justify-center w-full">
                <GoogleLogin
                  onSuccess={(res) => void handleGoogleSuccess(res)}
                  onError={() => setLocalError(t('login.googleWidgetFailed'))}
                  theme={theme === 'dark' ? 'filled_black' : 'outline'}
                  size="large"
                  shape="pill"
                  text="signin_with"
                  width="320"
                />
              </div>
            ) : (
              <div className="w-full rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-muted space-y-1.5">
                <p className="font-semibold text-primary">
                  {t('login.oauthMissingTitle')}
                </p>
                <p className="leading-relaxed">
                  {t('login.oauthMissingBodyPrefix')}
                  <code className="text-accent">.env</code>
                  {t('login.oauthMissingBodyMid')}
                  <code className="text-accent">VITE_GOOGLE_CLIENT_ID</code>
                  {t('login.oauthMissingBodyAnd')}
                  <code className="text-accent">backend/.env</code>:{' '}
                  <code className="text-accent">GOOGLE_CLIENT_ID</code>
                  {t('login.oauthMissingBodySuffix')}
                </p>
              </div>
            )}
          </div>

          {/* Highlights */}
          <div className="mt-7 pt-5 border-t border-line grid grid-cols-3 gap-3 text-center text-[11px] text-muted">
            <div className="rounded-xl bg-elevated/60 p-2.5">
              <Sparkles className="h-3.5 w-3.5 text-accent mx-auto mb-1" />
              <span className="font-medium text-primary block">{t('login.feat1Title')}</span>
              {t('login.feat1Sub')}
            </div>
            <div className="rounded-xl bg-elevated/60 p-2.5">
              <BookOpen className="h-3.5 w-3.5 text-secondary mx-auto mb-1" />
              <span className="font-medium text-primary block">{t('login.feat2Title')}</span>
              {t('login.feat2Sub')}
            </div>
            <div className="rounded-xl bg-elevated/60 p-2.5">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 mx-auto mb-1" />
              <span className="font-medium text-primary block">{t('login.feat3Title')}</span>
              {t('login.feat3Sub')}
            </div>
          </div>
        </div>
      </main>

      <footer className="relative z-10 py-4 text-center text-xs text-muted">
        {t('login.footer')}
      </footer>
    </div>
  );
};
