// Per-request context that deep code (like the realtime bus) can read without passing it around.
// clientId identifies the browser tab that made the request, so live updates reach the user's other tabs.
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();
export const requestContext = (req, _res, next) => {
  const raw = String(req.get('x-client-id') || '');
  store.run({ clientId: /^[A-Za-z0-9_-]{6,64}$/.test(raw) ? raw : null }, next);
};
export const currentClientId = () => store.getStore()?.clientId ?? null;
