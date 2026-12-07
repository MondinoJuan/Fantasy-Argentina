import { AsyncLocalStorage } from 'node:async_hooks';
import { GameRuleError } from '../domain/game-rules.js';

/** Per-request flags visible to services without passing the request through every call. */
interface RequestState { timedOut: boolean }
const storage = new AsyncLocalStorage<RequestState>();

export function runWithRequestState<T>(state: RequestState, callback: () => T): T {
  return storage.run(state, callback);
}

export function currentRequestState(): RequestState | undefined {
  return storage.getStore();
}

/** Called right before a transaction commits: after a timeout the client already got an error, so nothing may persist. */
export function assertRequestActive() {
  if (storage.getStore()?.timedOut) {
    throw new GameRuleError('La operación tardó demasiado y se canceló sin guardar cambios. Reintentá.', 503);
  }
}
