import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { GoogleOAuthProvider } from '@react-oauth/google';
import App from './App';
import { I18nProvider } from './i18n/I18nContext';
import './index.css';

const googleClientId =
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_GOOGLE_CLIENT_ID || '').trim() || 'unconfigured-google-client-id';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <GoogleOAuthProvider clientId={googleClientId}>
        <App />
      </GoogleOAuthProvider>
    </I18nProvider>
  </StrictMode>
);
