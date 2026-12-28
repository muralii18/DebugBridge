import http from 'http';
import { AddressInfo } from 'net';

export interface StartedAutomationFixture {
  baseUrl: string;
  hostWithPort: string;
  close: () => Promise<void>;
}

/**
 * Ephemeral local HTTP test fixture strictly for Phase 8.1 automated verification.
 * Binds only to 127.0.0.1:0 and is never mounted inside Express or production runtime.
 */
export const startAutomationTestFixture = async (): Promise<StartedAutomationFixture> => {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (reqUrl.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head><title>DebugBridge Test Fixture</title></head>
  <body>
    <h1 id="page-heading">Automation Fixture Home</h1>
    <form id="demo-form">
      <input id="username" type="text" />
      <input id="password" type="password" />
      <select id="role-select">
        <option value="viewer">Viewer</option>
        <option value="triager">Triager</option>
      </select>
      <button id="submit-btn" type="button">Submit Demo</button>
    </form>
    <input id="quick-search" type="text" placeholder="Press Enter" />
    <div id="status-banner">Idle</div>
    <script>
      document.getElementById('submit-btn').addEventListener('click', () => {
        const u = document.getElementById('username').value;
        const role = document.getElementById('role-select').value;
        document.getElementById('status-banner').textContent = 'Submitted ' + u + ' as ' + role;
      });
      document.getElementById('quick-search').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          document.getElementById('status-banner').textContent = 'Searched ' + e.target.value;
        }
      });
    </script>
  </body>
</html>`);
      return;
    }

    if (reqUrl.pathname === '/next-page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body><h2 id="next-heading">Navigation Succeeded</h2></body></html>`);
      return;
    }

    if (reqUrl.pathname === '/slow-element') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html><body>
  <div id="slow-container">Waiting...</div>
  <script>
    setTimeout(() => {
      const el = document.createElement('div');
      el.id = 'delayed-ready';
      el.textContent = 'Ready late';
      document.body.appendChild(el);
    }, 3000);
  </script>
</body></html>`);
      return;
    }

    if (reqUrl.pathname === '/js-error') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html><body>
  <div id="error-page">JS Error Page</div>
  <script>
    console.error('Simulated console failure token=leaky_secret_value Bearer abcdef12345');
    setTimeout(() => {
      throw new Error('Uncaught fixture boom Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.sig123456');
    }, 30);
  </script>
</body></html>`);
      return;
    }

    if (reqUrl.pathname === '/failed-request') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html><body>
  <div id="net-status">Loading...</div>
  <button id="trigger-fail-btn" type="button">Trigger Network Errors</button>
  <script>
    document.getElementById('trigger-fail-btn').addEventListener('click', () => {
      Promise.allSettled([
        fetch('/api/broken-500?token=topsecret999&page=1'),
        fetch('/api/drop-conn?password=badpass'),
      ]).then(() => {
        const done = document.createElement('div');
        done.id = 'net-done';
        done.textContent = 'Finished';
        document.body.appendChild(done);
      });
    });
  </script>
</body></html>`);
      return;
    }

    if (reqUrl.pathname === '/api/broken-500') {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Fixture internal server error' }));
      return;
    }

    if (reqUrl.pathname === '/api/drop-conn') {
      req.socket.destroy();
      return;
    }

    if (reqUrl.pathname === '/redirect-unauthorized') {
      const target = reqUrl.searchParams.get('target') || 'http://169.254.169.254/latest/meta-data/';
      res.writeHead(302, { Location: target });
      res.end();
      return;
    }

    if (reqUrl.pathname === '/isolation-write') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html><body>
  <div id="iso-write">Written</div>
  <script>
    document.cookie = 'debugbridge_fixture_cookie=secretA; path=/';
    localStorage.setItem('fixture_marker', 'secretA');
  </script>
</body></html>`);
      return;
    }

    if (reqUrl.pathname === '/isolation-read') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html><body>
  <div id="iso-state"></div>
  <script>
    const hasCookie = document.cookie.includes('secretA');
    const hasStorage = Boolean(localStorage.getItem('fixture_marker'));
    document.getElementById('iso-state').textContent =
      (hasCookie || hasStorage) ? 'LEAKED' : 'CLEAN';
  </script>
</body></html>`);
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    hostWithPort: `127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};
