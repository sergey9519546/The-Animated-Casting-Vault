#!/usr/bin/env python3
"""Apply the 2D-animated-still style audit (human visual verdicts).
Rejects: 3D renders, toys/merch promos, logos/graphic designs, comic art,
drawings/illustrations, model sheets, promo posters, collages, group shots,
wrong characters. Only genuine 2D animated series stills survive.
"""
import json, os, sqlite3

ROOT = '/home/z/my-project'
PUB = os.path.join(ROOT, 'public/characters')
MANIFEST = os.path.join(ROOT, 'scraper/data/images.json')
VERDICTS = os.path.join(ROOT, 'scraper/data/style-audit-verdicts.json')

# slug -> (verdict, reason) — from contact sheets + zoom inspection, 2026-11-06
A = {
 'alfred-pennyworth': '2D BTAS still, Alfred clear subject',
 'bane': '2D animated Bane, clear subject',
 'batgirl-barbara-gordon': '2D animated Batgirl still',
 'brainiac-x': '',  # placeholder removed below
 'catwoman-selina-kyle': '2D animated Catwoman still',
 'clayface': '2D animated Clayface still',
 'clayface-matt-hagen': '2D animated Clayface still',
 'commissioner-barbara-gordon': '2D animated elderly Barbara',
 'copperhead': '2D animated Copperhead still',
 'dana-tan': '2D animated Dana Tan still',
 'dr-achilles-milo': '2D animated Dr. Milo still',
 'flash-wally-west': '2D JL animated Flash still',
 'giganta': '2D animated giant Giganta, main subject',
 'gorilla-grodd': '2D JLU Grodd with headgear',
 'green-arrow-oliver-queen': '2D JLU Green Arrow still',
 'harley-quinn-harleen-quinzel': '2D animated Harley still',
 'hawkgirl-shayera-hol': '2D animated Hawkgirl still',
 'hawkman': '2D animated Hawkman still',
 'lex-luthor': '2D STAS/JLU Lex still, main subject',
 'mad-hatter-jervis-tetch': '2D BTAS Mad Hatter still',
 'man-bat-dr-kirk-langstrom': '2D animated Man-Bat still',
 'martian-manhunter-j-onn-j-onzz': '2D animated J\'Onn still',
 'officer-renee-montoya': '2D animated Montoya still',
 'penguin-oswald-cobblepot': '2D animated Penguin still',
 'poison-ivy-pamela-isley': '2D animated Ivy still',
 'professor-emil-hamilton': '2D animated Prof. Hamilton still',
 'riddler-edward-nigma': '2D animated Riddler still (The Batman)',
 'roland-daggett': '2D animated Daggett still',
 'rupert-thorne': '2D BTAS Thorne still, clear subject',
 'scarecrow-jonathan-crane': '2D TNBA Scarecrow redesign still',
 'star-sapphire': '2D animated Star Sapphire still',
 'supergirl-kara-in-ze': '2D animated Supergirl still',
 'toyman-winslow-schott': '2D STAS Toyman still',
 'vandal-savage': '2D JLU Savage still (small CN watermark)',
 'veronica-vreeland': '2D BTAS Veronica still',
 'vixen-mari-mccabe': '2D JLU still, Vixen central subject',
 'wonder-woman-diana': '2D animated Wonder Woman still',
 'mr-freeze-victor-fries': '2D animated Freeze still (dark scene)',
}
del A['brainiac-x']

R = {
 'amazo': 'wrong character: crying man with headband, not Amazo',
 'batman-terry-mcginnis': 'poster/graphic design: BATMAN BEYOND title art',
 'brainiac': 'comic book art, not animated series still',
 'clock-king': 'comic art with CLOCK KING title text',
 'detective-harvey-bullock': '3-panel comic strip, not animated still',
 'elongated-man': 'circular emblem/logo graphic design',
 'francine': 'hand drawing/illustration with text bubble',
 'green-lantern-john-stewart': 'group shot: Batman co-prominent',
 'green-lantern-kai-ro': '4-image collage of different Green Lanterns',
 'huntress': '4-panel collage mosaic, not single still',
 'jimmy-olsen': 'flat modern illustration, not TAS animation',
 'kalibak': 'graphic design meme card with DISGRACE text',
 'livewire': 'multi-image collage mosaic',
 'lucius-fox': 'WB model/production sheet, not still',
 'martha-kent': 'modern comic book art panel',
 'mary-mcginnis': 'group scene, Mary not main subject',
 'matt-mcginnis': 'comic book panel with captions',
 'mercy-graves': 'signed stylized design illustration',
 'metallo': '3-panel comic collage',
 'mr-terrific': 'comic book art with speech bubble',
 'parasite': 'Superman: Man of Steel comic cover',
 'question': 'promo poster with faded group behind',
 'ragdoll': 'character design illustration, flat bg',
 'rhino': 'wrong character: elderly man in suit, not Rhino',
 'robin-dick-grayson': 'group shot: Batman + two Robins',
 'robin-tim-drake': '2-panel collage: Harley + Robin',
 'spider-man-peter-parker': 'comic-style art of Peter+MJ, not still',
 'stargirl': 'white-background promo design art',
 'steel-john-henry-irons': 'group shot: Superman centered, not Steel',
 'summer-gleeson': '3D render/video-game style figure',
 'superman-clark-kent': 'Minimates toy promo graphic',
 'tala': 'wrong character: shirtless man profile',
 'talia-al-ghul': 'group scene, Talia not subject',
 'ultra-humanite': '2-panel comic art with speech bubbles',
 'vigilante': 'black-background promo design art',
 'volcana-claire-selton': 'comic art collage with Superman',
 'warhawk': 'comic cover art, multiple characters',
 'zeta': 'stylized graphic with TERRI text overlay',
}

json.dump({**{k: {'verdict': 'accept', 'reason': v} for k, v in A.items()},
           **{k: {'verdict': 'reject', 'reason': v} for k, v in R.items()}},
          open(VERDICTS, 'w'), indent=1)

manifest = json.load(open(MANIFEST))
removed, missing = [], []
for slug, reason in R.items():
    p = os.path.join(PUB, f'{slug}.jpg')
    if os.path.exists(p):
        os.remove(p); removed.append(slug)
    else:
        missing.append(slug)
    if slug in manifest:
        manifest[slug] = {**manifest[slug], 'url': '', 'requeued': f'style audit: {reason}'}
json.dump(manifest, open(MANIFEST, 'w'))

# sanity: every accept must exist on disk
gone = [s for s in A if not os.path.exists(os.path.join(PUB, f'{s}.jpg'))]
left = sorted(f[:-4] for f in os.listdir(PUB) if f.endswith('.jpg'))
print(f'removed={len(removed)} missing-already={len(missing)}')
print(f'accepts-missing-from-disk={gone}')
print(f'files-left={len(left)}')
print(f'manifest-entries={len(manifest)} with-url={sum(1 for v in manifest.values() if v.get("url"))}')
