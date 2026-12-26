'use client';

import { useEffect, useState } from 'react';
import { useDispatch } from 'react-redux';
import { markInitialized } from '../../lib/slices/authSlice';
import authService from '@/lib/authService';

export function AuthInitializer({ children }: { children: React.ReactNode }) {
  const dispatch = useDispatch();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let active = true;
    // Older versions kept the access token in localStorage. Remove it, so a token saved there is gone for good.
    try { localStorage.removeItem('auth'); } catch { /* storage may be unavailable */ }
    if (window.location.pathname === '/auth/google') { dispatch(markInitialized()); setReady(true); return; }
    // The access token is only in memory, so after a page load it is gone. The httpOnly refresh cookie gets a new one;
    // nothing is shown until that has finished, so a signed-in person never sees the login page flash up.
    const initialize = async () => {
      if (!authService.getAccessToken()) await authService.refreshToken();
      else authService.setupAutoRefresh();
      dispatch(markInitialized());
      if (active) setReady(true);
    };
    initialize();
    return () => { active = false; };
  }, [dispatch]);
  if (!ready) return <div className="min-h-screen grid place-items-center" role="status"><p className="text-sm text-gray-500">Opening your workspace…</p></div>;
  return <>{children}</>;
}
