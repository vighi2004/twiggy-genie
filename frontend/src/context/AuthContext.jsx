import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { commerceApi, setSessionExpiredHandler } from '../services/commerceApi.js';
import { getJwtExpiryMs } from '../services/authSession.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [session, setSession] = useState(null);
  const [status, setStatus] = useState('anonymous');

  const clearSession = useCallback(() => {
    queryClient.clear();
    setSession(null);
    setStatus('anonymous');
  }, [queryClient]);

  const signOut = useCallback(() => {
    clearSession();
    navigate('/', { replace: true });
  }, [clearSession, navigate]);

  const expireSession = useCallback(() => {
    clearSession();
    navigate('/login', { replace: true, state: { reason: 'expired' } });
  }, [clearSession, navigate]);

  useEffect(() => {
    setSessionExpiredHandler(expireSession);
    return () => setSessionExpiredHandler(null);
  }, [expireSession]);

  useEffect(() => {
    if (!session) return undefined;
    const expiresAt = getJwtExpiryMs(session.token);
    if (!expiresAt) return undefined;
    const timeout = window.setTimeout(expireSession, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [session, expireSession]);

  const acceptToken = useCallback(async (token) => {
    if (typeof token !== 'string' || !token) throw new Error('Authentication service did not return a session token.');
    const expiresAt = getJwtExpiryMs(token);
    if (expiresAt && expiresAt <= Date.now()) throw new Error('This session has expired. Please sign in again.');

    queryClient.clear();
    setStatus('loading');
    try {
      const { user } = await commerceApi.auth.getProfile(token);
      if (!user || typeof user !== 'object') throw new Error('The server returned an invalid profile.');
      setSession({ token, user });
      setStatus('authenticated');
      return user;
    } catch (error) {
      clearSession();
      throw error;
    }
  }, [clearSession, queryClient]);

  const signIn = useCallback(async (credentials) => {
    const result = await commerceApi.auth.login(credentials);
    return acceptToken(result?.token);
  }, [acceptToken]);

  const signUp = useCallback(async (profile) => {
    const result = await commerceApi.auth.signup(profile);
    return acceptToken(result?.token);
  }, [acceptToken]);

  const updateUser = useCallback((user) => {
    setSession((current) => current ? { ...current, user } : current);
  }, []);

  const value = useMemo(() => ({
    session,
    user: session?.user ?? null,
    token: session?.token ?? null,
    status,
    isAuthenticated: status === 'authenticated' && Boolean(session?.token),
    signIn,
    signUp,
    signOut,
    updateUser,
  }), [session, status, signIn, signUp, signOut, updateUser]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}


export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider.');
  return context;
}
