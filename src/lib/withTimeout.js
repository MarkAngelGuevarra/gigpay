/** Rejects with Error('TIMEOUT') when the promise takes longer than ms, so a frozen extension or RPC can't hang the app. */
export const withTimeout = (promise, ms) => {
  let timerId;
  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => reject(new Error('TIMEOUT')), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    clearTimeout(timerId);
  });
};
