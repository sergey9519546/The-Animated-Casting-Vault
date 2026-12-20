import json, collections, os

os.chdir('/home/z/my-project')

def load(p):
    try:
        with open(p) as f:
            return json.load(f)
    except Exception:
        return None

def counts(d):
    if isinstance(d, dict):
        vals = [v.get('status') if isinstance(v, dict) else v for v in d.values()]
        return len(vals), dict(collections.Counter(map(str, vals)))
    return None, None

m = load('scraper/audit/main-upgrades.json')
n, c = counts(m)
print('mains judged:', n, c)

g = load('scraper/audit/grid/grid-verdicts.json')
print('grid verdict keys:', len(g) if isinstance(g, dict) else 'MISSING')

gal = load('scraper/audit/gallery/verdicts.json')
print('gallery verdict keys:', len(gal) if isinstance(gal, dict) else 'MISSING')
