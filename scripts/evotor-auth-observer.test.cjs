'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {spawn} = require('node:child_process');
const http = require('node:http');
const path = require('node:path');

async function check(env, url, status, kind) {
  const code = `
    require(${JSON.stringify(path.join(__dirname, 'evotor-auth-observer.cjs'))});
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      const status = ${status};
      const type = 'application/json;lemuria-auth=unrecognized-48';
      if (${JSON.stringify(kind)} === 'array') res.writeHead(status, ['Content-Type', type]);
      else if (${JSON.stringify(kind)} === 'object') res.writeHead(status, {'content-type': type});
      else if (${JSON.stringify(kind)} === 'message') res.writeHead(status, 'Unauthorized', {'Content-Type': type});
      else { res.setHeader('Content-Type', type); res.statusCode = status; }
      res.end(JSON.stringify({ok:false,error:{code:'UNAUTHORIZED'}}));
    });
    server.listen(0, '127.0.0.1', () => process.send(server.address().port));
    process.on('message', () => server.close(() => process.exit()));
  `;
  const child = spawn(process.execPath, ['-e', code], {env:{...process.env, APP_ENV:env},stdio:['ignore','ignore','pipe','ipc']});
  let errors = '';
  child.stderr.on('data', data => { errors += data; });
  try {
    const port = await new Promise((resolve,reject) => {
      child.once('message',resolve); child.once('error',reject);
      child.once('exit',code => reject(new Error('Server exited: '+code+' '+errors)));
    });
    const secret = 'fixture-token-'.padEnd(48,'x');
    return await new Promise((resolve,reject) => {
      const req = http.request({host:'127.0.0.1',port,path:url,method:'POST',headers:{Authorization:'Bearer '+secret}}, res => {
        let body=''; res.on('data',data => {body+=data;});
        res.on('end',() => resolve({status:res.statusCode,type:res.headers['content-type'],body,secret}));
      });
      req.on('error',reject); req.end('{}');
    });
  } finally {
    const done = new Promise(resolve => child.once('exit',resolve));
    if (child.connected) child.send('close');
    else child.kill();
    await done;
  }
}

test('only staging checkout 401 receives a short supplied-key identifier', async () => {
  for (const kind of ['implicit','object','array','message']) {
    const r=await check('staging','/api/integrations/evotor/checkout',401,kind);
    assert.equal(r.status,401);
    assert.equal(r.body,'{"ok":false,"error":{"code":"UNAUTHORIZED"}}');
    assert.match(r.type,/^application\/json;lemuria-auth=unrecognized-48;kid=[0-9a-f]{12}$/);
    assert.ok(r.type.length<96);
    assert.ok(!JSON.stringify(r.type+r.body).includes(r.secret));
  }
});

test('production, other routes and successful responses remain unchanged', async () => {
  for (const [env,url,status] of [
    ['production','/api/integrations/evotor/checkout',401],
    ['staging','/api/health/ready',401],
    ['staging','/api/integrations/evotor/checkout',200]
  ]) {
    const r=await check(env,url,status,'object');
    assert.equal(r.status,status);
    assert.equal(r.type,'application/json;lemuria-auth=unrecognized-48');
    assert.equal(r.body,'{"ok":false,"error":{"code":"UNAUTHORIZED"}}');
  }
});
