'use strict';

// Temporary staging-only observability. This never accepts a credential,
// changes an HTTP status/body, reads expected credentials, or touches a job.
// The existing Android client displays Content-Type on errors, so append a
// short identifier of the credential actually received to that error header.
const {createHash} = require('node:crypto');
const http = require('node:http');
const installed = Symbol.for('lemuria.evotor.auth-observer.v1');
const path = '/api/integrations/evotor/checkout';

function identify(authorization) {
  if (typeof authorization !== 'string') return 'missing';
  const token = authorization.replace(/^Bearer /, '');
  return token ? createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 12) : 'empty';
}

function tagType(value, id) {
  const mime = typeof value === 'string' && value ? value : 'application/json';
  return mime.replace(/;\s*kid=[^;\s]*/g, '') + ';kid=' + id;
}

function install() {
  if (process.env.APP_ENV !== 'staging' || http.Server.prototype[installed]) return;
  const emit = http.Server.prototype.emit;
  Object.defineProperty(http.Server.prototype, installed, {value: true});
  http.Server.prototype.emit = function(event, ...args) {
    if (event === 'request') {
      const [req, res] = args;
      if (req && res && String(req.url || '').split('?')[0] === path) {
        const id = identify(req.headers.authorization);
        const writeHead = res.writeHead;
        res.writeHead = function(status, ...rest) {
          if (status === 401 && !this.headersSent) {
            const index = typeof rest[0] === 'string' ? 1 : 0;
            const headers = rest[index];
            let current = this.getHeader('content-type');
            if (Array.isArray(headers)) {
              const copied = headers.slice();
              let found = false;
              for (let i = 0; i + 1 < copied.length; i += 2) {
                if (String(copied[i]).toLowerCase() !== 'content-type') continue;
                copied[i + 1] = tagType(copied[i + 1], id);
                found = true;
              }
              if (!found) copied.push('Content-Type', tagType(current, id));
              rest[index] = copied;
            } else if (headers && typeof headers === 'object') {
              const copied = {...headers};
              const key = Object.keys(copied).find(key => key.toLowerCase() === 'content-type');
              if (key) current = copied[key];
              copied[key || 'Content-Type'] = tagType(current, id);
              rest[index] = copied;
            } else {
              this.setHeader('Content-Type', tagType(current, id));
            }
          }
          return writeHead.call(this, status, ...rest);
        };
      }
    }
    return emit.call(this, event, ...args);
  };
}

install();
module.exports = {identify, tagType};
