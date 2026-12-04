import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { get, post, setCsrf } from '../api/client.js';

const Ctx = createContext(null);
/** Who was signed in last on this browser: a "continue where you were" link is only for that same person. */
export const LAST_USER = 'o2.lastUser';

export function AuthProvider({ children }) {
  const [me, setMe] = useState(undefined); // undefined = loading, null = anonymous
  const [signedOut, setSignedOut] = useState(false); // true after "Sign out": the next sign-in starts on the dashboard
  const apply = (data) => {
    setCsrf(data?.csrfToken); setMe(data);
    if (data?.user?.id) { try { localStorage.setItem(LAST_USER, data.user.id); } catch { /* ignore */ } }
    return data;
  };
  const refresh = useCallback(() => get('/auth/me').then(apply).catch(() => apply(null)), []);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    const onExpired = () => apply(null);
    window.addEventListener('auth:expired', onExpired);
    return () => window.removeEventListener('auth:expired', onExpired);
  }, []);
  const value = useMemo(() => ({
    me, user: me?.user, role: me?.role, org: me?.organization, isCustomer: me?.role === 'CUSTOMER',
    can: (cap) => Boolean(me?.permissions?.org?.[cap]?.includes(me.role)),
    signedOut,
    login: (email, password) => post('/auth/login', { email, password }).then((d) => { setSignedOut(false); return apply(d); }),
    acceptInvite: (body) => post('/auth/invitations/accept', body).then(apply),
    logout: () => { setSignedOut(true); return post('/auth/logout').finally(() => apply(null)); },
    refresh,
  }), [me, refresh, signedOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
/** Project-level capability check against the server-provided matrix (UI only; the server enforces). */
export function projectCan(me, projectRole, cap) {
  return Boolean(projectRole && me?.permissions?.project?.[cap]?.includes(projectRole));
}
