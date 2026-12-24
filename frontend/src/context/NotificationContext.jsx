import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { ErrorToast } from '../components/ui/ErrorToast.jsx';

const NotificationContext = createContext(null);

export function NotificationProvider({ children }) {
  const [error, setError] = useState('');
  const dismiss = useCallback(() => setError(''), []);
  const notifyError = useCallback((message) => setError(message || 'Something went wrong. Please try again.'), []);
  const value = useMemo(() => ({ notifyError, dismiss }), [notifyError, dismiss]);
  return <NotificationContext.Provider value={value}>{children}<ErrorToast message={error} onDismiss={dismiss} /></NotificationContext.Provider>;
}

export function useNotifications() {
  const context = useContext(NotificationContext);
  if (!context) throw new Error('useNotifications must be used inside NotificationProvider.');
  return context;
}
