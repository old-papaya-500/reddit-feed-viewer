// mock_fetch_preload.js - Preload liviano para tests offline (redirige fetch a servidor mock local y acelera timers)
'use strict';

if (process.env.REDDIT_TEST_FAST_TIMERS === '1') {
  const origSetTimeout = global.setTimeout;
  global.setTimeout = function fastSetTimeout(fn, _ms, ...args) {
    return origSetTimeout(fn, 0, ...args);
  };
}

if (process.env.REDDIT_TEST_PROXY_URL) {
  const proxyUrl = process.env.REDDIT_TEST_PROXY_URL;
  const origFetch = global.fetch.bind(global);

  global.fetch = async function mockProxyFetch(input, init = {}) {
    const targetUrl = typeof input === 'string'
      ? input
      : (input && typeof input.url === 'string' ? input.url : String(input));

    const headers = Object.assign({}, init.headers || {}, {
      'x-mock-target-url': targetUrl
    });

    const res = await origFetch(proxyUrl, {
      method: init.method || 'GET',
      headers
    });

    if (res.headers.get('x-mock-network-error') === '1') {
      throw new TypeError(`Simulated network error for ${targetUrl}`);
    }

    return res;
  };
}
