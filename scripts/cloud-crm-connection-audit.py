#!/usr/bin/env python3
"""Read-only inspection of the exact active CRM image, not an old source/archive.

Run inside the owner's authenticated Yandex Cloud Shell. Credentials remain in
memory or a private temporary registry-auth directory; never print environment,
Lockbox payloads, database contents, or tokens. No revision/database/IAM changes.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile

CONTAINER = 'bbaqa5r6njb9nrqhaohq'
BASE = 'sha256:43000d6ee0539e58232d397d34430bf0897b988ccc2163f9c3d7144e9ea19acc'
REPOSITORY = 'cr.yandex/crprmg5vv1ubl0u4fpad/lemuria-app'


def run(args):
    return subprocess.check_output(args, text=True, timeout=60)


def main():
    revisions = json.loads(run(['yc', 'serverless', 'container', 'revision', 'list',
                                '--container-id', CONTAINER, '--format', 'json-rest']))
    active, = [r for r in revisions if r['status'] == 'ACTIVE']
    assert active['image']['imageDigest'] == BASE, 'Active image changed; re-audit required'
    root = Path(tempfile.mkdtemp(prefix='lemuria-live-connection-audit-'))
    os.chmod(root, 0o700)
    crane = Path.home() / 'lemuria-crm-report-fix-20261104/tools/crane'
    files = {}
    with tempfile.TemporaryDirectory(prefix='lemuria-readonly-registry-') as auth:
        env = dict(os.environ, DOCKER_CONFIG=auth)
        subprocess.run([str(crane), 'auth', 'login', 'cr.yandex', '-u', 'iam', '--password-stdin'],
                       input=run(['yc', 'iam', 'create-token']), text=True, capture_output=True,
                       check=True, timeout=30, env=env)
        proc = subprocess.Popen([str(crane), 'export', REPOSITORY + '@' + BASE, '-'],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
        with tarfile.open(fileobj=proc.stdout, mode='r|') as image:
            for entry in image:
                name = entry.name.removeprefix('./')
                if not entry.isfile() or not name.startswith('app/'):
                    continue
                rel = name[4:]
                if '..' in Path(rel).parts or Path(rel).is_absolute():
                    raise ValueError('Unsafe image path')
                allowed = (rel.startswith('.next/server/') and rel.endswith('.js')) or (
                    '/' not in rel and rel.endswith('.cjs'))
                if not allowed:
                    continue
                assert entry.size < 20_000_000, 'Unexpectedly large code member'
                data = image.extractfile(entry).read()
                dest = root / 'app' / rel
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)
                files[rel] = data.decode('utf-8', errors='replace')
        assert proc.wait(timeout=30) == 0, 'Registry export failed'
    markers = ['public.read.sessions', 'public.read.content', 'DATABASE_ERROR',
               'DATABASE_RETRY', 'max_idle_connection_lifetime', 'max_connection_lifetime']
    selected = []
    for name, body in files.items():
        hits = [m for m in markers if m in body]
        if hits:
            selected.append({'path': name, 'sha256': hashlib.sha256(body.encode()).hexdigest(),
                             'markers': hits})
    report = {'revision': active['id'], 'digest': BASE, 'extractedCodeFiles': len(files),
              'workspace': str(root), 'matches': selected}
    (root / 'audit.json').write_text(json.dumps(report, indent=2))
    # Bounded report only. The extracted code stays private in Cloud Shell.
    print(json.dumps({k: v for k, v in report.items() if k != 'matches'}))
    for marker in markers:
        names = [r['path'] for r in selected if marker in r['markers']]
        print(json.dumps({'marker': marker, 'count': len(names), 'examples': names[:4]}))


if __name__ == '__main__':
    main()
