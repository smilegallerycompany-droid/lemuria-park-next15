#!/usr/bin/env python3
"""Staging-only, asset-only checkout recovery release. No API/schema/IAM changes.

Preserve the active staging configuration, pin its image, version the modified
client asset and update its manifest references. Keep private rollback snapshots
in /tmp. Requires the owner's authenticated Cloud Shell and its existing crane.
"""
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
from urllib.parse import urlparse

STAGING = 'bba8dkct9jn9885jcd6n'
PRODUCTION = 'bbaqa5r6njb9nrqhaohq'
BASE = 'sha256:3c142853a24e891c96b7d1de1fa96b579d9f5d433733719e92e1b5d2e71099ed'
REPO = 'cr.yandex/crprmg5vv1ubl0u4fpad/lemuria-app'
ORIGIN = 'https://d5d9sorlbdsebnpfr97f.0ly8ed4d.apigw.yandexcloud.net'
OLD_LENGTH = 5481
OLD_HASH = 'a8af48ebdfac4ed0746983fd7bee79fae09fec8db3263f9228bc89c608e0bbd6'
FIELDS = ['containerId', 'resources', 'executionTimeout', 'serviceAccountId',
          'concurrency', 'connectivity', 'provisionPolicy', 'secrets', 'logOptions',
          'scalingPolicy', 'storageMounts', 'mounts', 'runtime', 'metadataOptions',
          'asyncInvocationConfig']
WORK = Path(tempfile.gettempdir()) / ('lemuria-browser-recovery-20261204-' + str(os.getuid()))


def run(args, **kw):
    return subprocess.check_output(args, text=True, timeout=kw.pop('timeout', 90), **kw).strip()


def yc(*args):
    return json.loads(run(['yc', *args, '--format', 'json-rest']))


def active(container):
    row, = [r for r in yc('serverless', 'container', 'revision', 'list',
                          '--container-id', container) if r['status'] == 'ACTIVE']
    return row


def save(name, value):
    WORK.mkdir(mode=0o700, exist_ok=True)
    os.chmod(WORK, 0o700)
    path = WORK / name
    path.write_text(json.dumps(value, indent=2))
    os.chmod(path, 0o600)


def read(name):
    return json.loads((WORK / name).read_text())


def isolated(row):
    env = row['image'].get('environment', {})
    assert row['containerId'] == STAGING and env['APP_ENV'] == 'staging'
    assert env.get('RUN_MIGRATE_ON_START', '0') == '0'
    assert env.get('RUN_STAGING_SEED_ON_START', '0') == '0'
    url = env.get('DATABASE_URL')
    if not url:
        ref, = [s for s in row['secrets'] if s['environmentVariable'] == 'DATABASE_URL']
        args = ['lockbox', 'payload', 'get', '--id', ref['id']]
        if ref.get('versionId'): args += ['--version-id', ref['versionId']]
        url = next(e['textValue'] for e in yc(*args)['entries'] if e['key'] == ref['key'])
    assert urlparse(url).path == '/lemuria_staging'


def cashier_asset(root):
    assets = json.loads((root / '.next/app-build-manifest.json').read_text())['pages']['/(cashier)/cashier/page']
    path, = [name for name in assets if re.fullmatch(
        r'static/chunks/app/\(cashier\)/cashier/page-[^/]+\.js', name)]
    result = root / '.next' / path
    assert result.is_file(), 'Cashier manifest references a missing asset'
    return result


def build(browser_file):
    assert not (WORK / 'staging-before.json').exists(), 'Do not overwrite rollback state'
    stage, prod = active(STAGING), active(PRODUCTION)
    assert stage['image']['imageDigest'] == BASE, 'Staging changed; re-audit required'
    isolated(stage)
    save('staging-before.json', stage)
    save('production-identity.json', {'id': prod['id'], 'digest': prod['image']['imageDigest']})
    browser = Path(browser_file).read_bytes()
    assert b'const controller=new AbortController()' in browser
    assert b'finally{clearTimeout(timeout);}' in browser
    root = WORK / 'rootfs'
    root.mkdir(mode=0o700)
    crane = str(Path.home() / 'lemuria-crm-report-fix-20261104/tools/crane')
    with tempfile.TemporaryDirectory(prefix='lemuria-stage-registry-') as auth:
        env = dict(os.environ, DOCKER_CONFIG=auth)
        subprocess.run([crane, 'auth', 'login', 'cr.yandex', '-u', 'iam', '--password-stdin'],
                       input=run(['yc', 'iam', 'create-token']), text=True, capture_output=True,
                       check=True, timeout=30, env=env)
        proc = subprocess.Popen([crane, 'export', REPO + '@' + BASE, '-'],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
        with tarfile.open(fileobj=proc.stdout, mode='r|') as image:
            for entry in image:
                name = entry.name.removeprefix('./')
                if not entry.isfile() or not name.startswith('app/.next/'): continue
                rel = name[4:]
                assert '..' not in Path(rel).parts
                keep = rel.endswith('.json') or (rel.startswith('.next/server/') and rel.endswith('.js'))
                keep = keep or bool(re.fullmatch(r'\.next/static/chunks/app/\(cashier\)/cashier/page-[^/]+\.js', rel))
                if keep:
                    assert entry.size < 20_000_000
                    dest = root / rel
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(image.extractfile(entry).read())
        assert proc.wait(timeout=30) == 0, 'Image export failed'
        old = cashier_asset(root)
        data = old.read_bytes()
        assert hashlib.sha256(data[:OLD_LENGTH]).hexdigest() == OLD_HASH, 'Unknown payment client prefix'
        updated = browser + data[OLD_LENGTH:]
        digest = hashlib.sha256(updated).hexdigest()
        new = old.with_name('page-' + digest[:20] + '.js')
        assert new != old and not new.exists()
        new.write_bytes(updated)
        run(['node', '--check', str(new)])
        changed = [new]
        for path in root.rglob('*'):
            if not path.is_file() or path in (old, new): continue
            data = path.read_bytes()
            if old.name.encode() in data:
                path.write_bytes(data.replace(old.name.encode(), new.name.encode()))
                if path.suffix == '.js': run(['node', '--check', str(path)])
                if path.suffix == '.json': json.loads(path.read_text())
                changed.append(path)
        assert len(changed) >= 3, 'Expected both app and client-reference manifest updates'
        name = 'evotor-browser-recovery-20261204-' + digest[:8]
        manifest = {'releaseId': name, 'baseImageDigest': BASE, 'stagingOnly': True,
                    'asset': str(new.relative_to(root)), 'sha256': digest,
                    'updatedReferences': len(changed) - 1}
        public = root / 'public/evotor-browser-release.json'
        public.parent.mkdir(exist_ok=True)
        public.write_text(json.dumps(manifest))
        changed.append(public)
        layer = WORK / 'layer.tar'
        with tarfile.open(layer, 'w') as archive:
            for path in changed: archive.add(path, arcname='app/' + str(path.relative_to(root)), recursive=False)
        uri = REPO + ':' + name
        run([crane, 'append', '-b', REPO + '@' + BASE, '-f', str(layer), '-t', uri], env=env, timeout=240)
        image_digest = run([crane, 'digest', uri], env=env)
    assert re.fullmatch(r'sha256:[0-9a-f]{64}', image_digest)
    save('candidate.json', {**manifest, 'digest': image_digest, 'image': REPO + '@' + image_digest})
    print(json.dumps(read('candidate.json')))


def deploy(rollback=False):
    before, candidate, current = read('staging-before.json'), read('candidate.json'), active(STAGING)
    isolated(before)
    assert active(PRODUCTION)['id'] == read('production-identity.json')['id'], 'Production changed independently'
    assert (current['image']['imageDigest'] == candidate['digest'] if rollback else current['id'] == before['id'])
    body = {k: copy.deepcopy(before[k]) for k in FIELDS if k in before}
    spec = {k: copy.deepcopy(before['image'][k]) for k in ['command', 'args', 'environment', 'workingDir'] if k in before['image']}
    for key in ['command', 'args']:
        if isinstance(spec.get(key), list): spec[key] = {key: spec[key]}
    spec['imageUrl'] = REPO + '@' + BASE if rollback else candidate['image']
    body['imageSpec'] = spec
    body['description'] = 'Rollback browser recovery' if rollback else candidate['releaseId']
    assert body['containerId'] == STAGING
    request = urllib.request.Request('https://serverless-containers.api.cloud.yandex.net/containers/v1/revisions:deploy',
        data=json.dumps(body).encode(), method='POST',
        headers={'Authorization': 'Bearer ' + run(['yc', 'iam', 'create-token']), 'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=60) as response: operation = json.load(response)
    save('rollback-operation.json' if rollback else 'deploy-operation.json', {'id': operation['id']})
    print(json.dumps({'operation': operation['id'], 'rollback': rollback, 'target': 'staging'}))


def verify():
    candidate, current = read('candidate.json'), active(STAGING)
    assert current['image']['imageDigest'] == candidate['digest']
    isolated(current)
    def get(path):
        with urllib.request.urlopen(ORIGIN + path, timeout=30) as response:
            assert response.status == 200
            return response.read()
    assert json.loads(get('/api/health/ready'))['checks']['database'] == 'ok'
    manifest = json.loads(get('/evotor-browser-release.json'))
    assert manifest['releaseId'] == candidate['releaseId']
    assert hashlib.sha256(get('/_next/' + candidate['asset'].removeprefix('.next/'))).hexdigest() == candidate['sha256']
    assert active(PRODUCTION)['id'] == read('production-identity.json')['id']
    result = {'verified': True, 'stagingRevision': current['id'], 'releaseId': candidate['releaseId'],
              'database': 'ok', 'newAssetVerified': True, 'productionRevisionPreserved': True}
    save('verified.json', result)
    print(json.dumps(result))


if __name__ == '__main__':
    action = sys.argv[1]
    if action == 'build': build(sys.argv[2])
    elif action == 'deploy': deploy()
    elif action == 'rollback': deploy(True)
    elif action == 'verify': verify()
    else: raise SystemExit('Only build/deploy/verify/rollback of staging are supported')
