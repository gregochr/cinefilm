// How long the player waits before trying again after a fatal network error, in ms. A leaf module: the engine and the
// bank front both read it, and neither may import the other for it.
export const RECONNECT_MS = 5000;

// hls.js's longest delay between a failed fragment load and its retry, in ms (`maxRetryDelayMs` of the fragment policy).
export const MAX_RETRY_DELAY_MS = 8000;
