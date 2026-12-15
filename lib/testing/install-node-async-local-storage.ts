import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Next's request storage uses a real AsyncLocalStorage only when the constructor
 * is already on globalThis. Node does not put it there, so tests install it
 * before Next is imported. This file must be imported first.
 */
const host = globalThis as { AsyncLocalStorage?: typeof AsyncLocalStorage };
if (!host.AsyncLocalStorage) host.AsyncLocalStorage = AsyncLocalStorage;
