#!/usr/bin/env python3
"""Check every @radix-ui/* dependency pin in package.json against the npm registry."""
import json
import urllib.request

with open('package.json') as f:
    pkg = json.load(f)

deps = {k: v for k, v in {**pkg.get('dependencies', {}), **pkg.get('devDependencies', {})}.items()
        if k.startswith('@radix-ui/')}

for name, spec in deps.items():
    if not spec.startswith('^'):
        continue
    want = spec[1:]
    try:
        with urllib.request.urlopen(f'https://registry.npmjs.org/{name.replace("/", "%2f")}', timeout=20) as r:
            data = json.load(r)
        versions = [v for v in data['versions'] if '-' not in v]
        ok = any(v >= want for v in versions)
        latest = versions[-1] if versions else '?'
        status = 'OK' if ok else 'BROKEN'
        print(f'{status:6} {name:45} {spec:12} latest={latest}')
    except Exception as e:
        print(f'ERR    {name:45} {spec:12} {e}')
