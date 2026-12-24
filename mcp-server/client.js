import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

dotenv.config();

export class ClaimApiClient {
  constructor(baseUrl = process.env.API_BASE_URL || 'http://localhost:5000') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.token = process.env.AUTH_TOKEN || null;
    this.user = null;
    this.timeoutMs = Number(process.env.API_TIMEOUT_MS) || 30000;
  }

  // Every call to the API goes through here so a stuck or cold-starting API cannot hang a tool.
  async fetchWithTimeout(url, init = {}) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) {
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        throw new Error(`The YDesk API did not respond within ${Math.round(this.timeoutMs / 1000)} s`);
      }
      if (error.name === 'TypeError') {
        throw new Error(`Cannot reach the YDesk API at ${this.baseUrl} (${error.cause?.code || error.message})`);
      }
      throw error;
    }
  }

  setToken(token) {
    this.token = token;
  }

  setUser(user) {
    this.user = user;
  }

  get isAuthenticated() {
    return !!this.token;
  }

  get currentRole() {
    return this.user?.role || null;
  }

  hasRole(...allowedRoles) {
    if (!this.user || !this.user.role) return false;
    return allowedRoles.includes(this.user.role);
  }

  async login(email, password) {
    const res = await this.fetchWithTimeout(`${this.baseUrl}/api/auth/token/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password })
    });

    const data = await readJson(res);
    if (!res.ok) {
      throw new Error(data.details || data.error || 'Authentication failed');
    }

    this.token = data.accessToken;
    this.user = data.user;
    return data;
  }

  logout() {
    this.token = null;
    this.user = null;
  }

  async getProfile() {
    if (!this.token) {
      throw new Error('Not authenticated. Please call login first.');
    }

    const res = await this.fetchWithTimeout(`${this.baseUrl}/api/auth/me/`, {
      headers: {
        'Authorization': `Bearer ${this.token}`,
        'Content-Type': 'application/json'
      }
    });

    const data = await readJson(res);
    if (!res.ok) {
      throw new Error(errorText(data) || 'Failed to fetch profile');
    }

    this.user = data.user || data;
    return this.user;
  }

  // Sends an authenticated request. When the token has expired and CLAIM_USER_EMAIL /
  // CLAIM_USER_PASSWORD are set, logs in again once and retries.
  async authorizedFetch(url, options = {}) {
    const send = () => this.fetchWithTimeout(url, {
      ...options,
      headers: { 'Authorization': `Bearer ${this.token}`, ...(options.headers || {}) }
    });
    const res = await send();
    if (res.status !== 401) return res;

    const data = await readJson(res.clone()).catch(() => ({}));
    if (!/expired/i.test(data.details || '')) return res;
    if (process.env.CLAIM_USER_EMAIL && process.env.CLAIM_USER_PASSWORD) {
      try {
        await this.login(process.env.CLAIM_USER_EMAIL, process.env.CLAIM_USER_PASSWORD);
        return await send();
      } catch {
        // fall through to the session-expired message
      }
    }
    throw sessionExpired();
  }

  async request(endpoint, options = {}) {
    if (!this.token) {
      throw new Error('Authentication required. Please log in with the login tool first.');
    }

    const url = `${this.baseUrl}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
    const res = await this.authorizedFetch(url, options);

    const contentType = res.headers.get('content-type') || '';
    let responseData;
    if (contentType.includes('application/json')) {
      responseData = await res.json();
    } else {
      const text = await res.text();
      try {
        responseData = JSON.parse(text);
      } catch {
        responseData = text;
      }
    }

    if (!res.ok) {
      const errorMsg = typeof responseData === 'object' && responseData !== null
        ? (errorText(responseData) || JSON.stringify(responseData))
        : (contentType.includes('text/html') ? `API returned ${res.status} ${res.statusText}` : responseData);
      const err = new Error(errorMsg || `Request failed with status ${res.status}`);
      err.status = res.status;
      err.data = responseData;
      throw err;
    }

    return responseData;
  }

  // Helper for multipart/form-data claim submission
  // files: [{ path, lineItemIndex?, label? }]. A bare string path is attached to the first line.
  async submitClaim({ claimData, files = [] }) {
    if (!this.token) {
      throw new Error('Authentication required. Please log in first.');
    }

    const receipts = files.map(file => (typeof file === 'string' ? { path: file } : file));
    const missing = receipts.filter(file => !fs.existsSync(file.path) || !fs.statSync(file.path).isFile());
    if (missing.length > 0) {
      throw new Error(`Receipt file not found: ${missing.map(file => file.path).join(', ')}. Nothing was submitted.`);
    }
    const lineCount = claimData.lineItems?.length || 0;
    const badLine = receipts.find(file => (file.lineItemIndex || 0) >= lineCount);
    if (badLine) {
      throw new Error(`Receipt ${badLine.path} points at line ${(badLine.lineItemIndex || 0) + 1}, but the claim has ${lineCount} line item(s).`);
    }

    const formData = new FormData();
    formData.append('claimData', JSON.stringify(claimData));

    const mimeTypes = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.pdf': 'application/pdf'
    };
    const fileMapping = {};
    for (const file of receipts) {
      // Receipts are matched to lines by name, so two files called "bill.pdf" need different names.
      const ext = path.extname(file.path);
      const stem = path.basename(file.path, ext);
      let fileName = path.basename(file.path);
      for (let copy = 2; Object.hasOwn(fileMapping, fileName); copy += 1) fileName = `${stem} (${copy})${ext}`;
      const mimeType = mimeTypes[ext.toLowerCase()] || 'application/octet-stream';
      formData.append('files', new Blob([fs.readFileSync(file.path)], { type: mimeType }), fileName);
      fileMapping[fileName] = { lineItemIndex: file.lineItemIndex || 0, label: file.label || 'supporting_doc' };
    }
    formData.append('fileMapping', JSON.stringify(fileMapping));

    const res = await this.authorizedFetch(`${this.baseUrl}/api/claims`, {
      method: 'POST',
      body: formData
    });

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Server returned status ${res.status}: ${text.slice(0, 300)}`);
    }

    if (!res.ok) {
      const msg = errorText(data) || (data.violations ? JSON.stringify(data.violations) : 'Failed to submit claim');
      throw new Error(msg);
    }
    return data;
  }
}

function sessionExpired() {
  const err = new Error('Session expired. Please log in again with the login tool.');
  err.status = 401;
  return err;
}

// The API's generic "Authentication failed" hides the useful detail (e.g. "Token expired").
function errorText(data) {
  if (!data || typeof data !== 'object') return data;
  if (/expired/i.test(data.details || '')) return sessionExpired().message;
  if (data.error === 'Authentication failed' && data.details) return data.details;
  return data.error || data.message || data.details;
}

// Parses a JSON body; a gateway's HTML error page becomes "API returned 502 Bad Gateway".
async function readJson(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`API returned ${res.status} ${res.statusText}`.trim());
  }
}
