#!/usr/bin/env python3
"""Build scraper/data/show-bibles.json — the researched story bibles.

Sources of truth (fetched 2026-11-21, cached in scraper/audit/):
- wiki-lead-wikitext.json / wiki-lead-extracts.json (Wikipedia leads + infoboxes):
  air dates, episode counts, season counts, networks, studios, creators,
  developers, and award counts for every show.
- Established on-screen canon for season arcs and rosters (episode titles named
  in seasonArcs are anchors, not database claims).

Backward compatibility: every show keeps the original top-level `show` and
`premise` keys — the backstories LLM worker grounds on premise.substring(0,420)
and /api/stories builds its World blurb from premise. New sections extend it.
"""
import json

B = {}

B['btas'] = {
    "show": "Batman: The Animated Series",
    "short": "BTAS",
    "franchise": "DC",
    "years": "1992–1995",
    "aired": "September 5, 1992 – September 15, 1995",
    "network": "Fox Kids",
    "studio": "Warner Bros. Animation",
    "creators": "Bruce Timm & Eric Radomski",
    "episodes": 85,
    "seasons": 2,
    "format": "22-min episodes",
    "tagline": "One man, one vow, one city of shadows — the noir that started the DCAU.",
    "premise": "By day, Bruce Wayne is Gotham's aloof young philanthropist; by night he is Batman, a masked detective waging a one-man war on crime in a gothic art-deco city where the old mob — Rupert Thorne, Arnold Stromwell — is giving way to a new breed of costumed criminal: Joker, Two-Face, Mr. Freeze, Catwoman, Poison Ivy, Ra's al Ghul. Midway through its run the series was retitled The Adventures of Batman & Robin and promoted Dick Grayson to co-lead. Nearly every episode is a self-contained noir: a crime, an investigation, and a villain written as the lead of their own tragedy.",
    "world": "Gotham City is the show's silent partner: dirigibles drift past art-deco spires, black sedans crawl rain-slick streets, nightclubs smoke, Arkham Asylum looms. Backgrounds were painted on black paper — the famous 'dark deco' look — fusing 1940s German expressionism with World's Fair futurism: a city frozen somewhere between 1939 and forever, where technology stops at vacuum tubes and every skyline silhouette hides a gargoyle.",
    "tone": "Film noir played straight, for kids and adults at once: slow shadowy camera moves, real stakes, real grief. Mr. Freeze is a husband keeping his dying wife alive on ice; Two-Face is a friend the city broke; Baby-Doll is childhood itself, weaponized. Violence is stylized and death is real, and Shirley Walker's full-orchestra score plays every stakeout like a '40s detective picture.",
    "themes": ["The cost of a vow", "Tragedy behind the mask", "The city as a character", "Justice versus vengeance", "Rogues as broken mirrors"],
    "ensemble": "A tight family core — Batman, Alfred, Robin, Batgirl, Commissioner Gordon, detectives Bullock and Montoya — ringed by the definitive rogues gallery, each villain engineered as the lead of their own tragedy, plus a deep bench of one-off civilians, henchmen, scientists and judges that keeps Gotham fully inhabited.",
    "seasonArcs": [
        {"label": "Season 1 (1992–93)", "arc": "Sixty-five episodes of foundation: the mob city of Thorne and Stromwell gives way to costumed crime as Joker, Two-Face, Mr. Freeze, Catwoman, Poison Ivy, the Scarecrow, the Mad Hatter and Ra's al Ghul make their definitive animated debuts; Robin's origin ('Robin's Reckoning') and Batgirl's debut ('Shadow of the Bat') widen the family, and 'Heart of Ice' rewrites Mr. Freeze as tragedy."},
        {"label": "Season 2 (1994–95) · The Adventures of Batman & Robin", "arc": "Robin takes co-billing and a bigger role as the final twenty episodes lean into action and wit: 'Harley and Ivy' mints the duo, 'Trial' puts Batman on the stand before his own rogues, and Barbara Gordon returns in 'Batgirl Returns'."},
    ],
    "continuity": "The series that started the DC Animated Universe. It flows directly into The New Batman Adventures, shares its redesigned house style with Superman: The Animated Series, and its feature films — Batman: Mask of the Phantasm (1993) and Batman & Mr. Freeze: SubZero (1998) — belong to this era; its cast echoes through Batman Beyond and the Justice League shows.",
    "legacy": "Emmy-winning — multiple Daytime Emmy Awards plus the Primetime Emmy for Outstanding Animated Programming — and routinely ranked among the greatest animated series ever made. It defined Batman for a generation, reinvented Mr. Freeze, and introduced Harley Quinn to the world.",
}

B['tnba'] = {
    "show": "The New Batman Adventures",
    "short": "TNBA",
    "franchise": "DC",
    "years": "1997–1999",
    "aired": "September 13, 1997 – January 16, 1999",
    "network": "Kids' WB",
    "studio": "Warner Bros. Television Animation",
    "creators": "Continuation of Batman: The Animated Series (Timm/Radomski era)",
    "episodes": 24,
    "seasons": 1,
    "format": "22-min episodes",
    "tagline": "The family grows, the art sharpens, the war hardens.",
    "premise": "Two years on, Bruce Wayne's war has a roster: Dick Grayson has quit the Robin identity after a falling-out and now works Gotham's nights as Nightwing; a new, younger Robin — Tim Drake — wears the colors; and Barbara Gordon's Batgirl is a full partner in a sleeker, colder city. Aired alongside Superman: The Animated Series under The New Batman/Superman Adventures banner, the 24-episode run trades its parent's gothic deco for streamlined designs and shorter, harder-edged crime stories.",
    "world": "The same Gotham, redrawn: art deco gives way to sharp angles and colder blues to match the Metropolis of its sister show. The mob is a memory, costumed villainy is the new normal, and Batman's darker, tighter silhouette patrols a city that has learned to live with him — mostly.",
    "tone": "Faster and meaner than BTAS: brisk capers and dry wit wrapped around some of the darkest stories in the DCAU — 'Over the Edge' imagines Batgirl's death and Gordon's war on Batman; 'Growing Pains' hides a Clayface horror inside a teen drama; 'Old Wounds' shows the night Dick Grayson left.",
    "themes": ["Families that fracture", "Legacy and succession", "Old wounds, new masks", "The war hardens its soldiers"],
    "ensemble": "The widest classic-era Bat-family — Batman, Nightwing, Tim Drake's Robin, Batgirl, Alfred, Gordon, Bullock — against evolved rogues (a leaner Joker with Harley, a re-scarred Two-Face, Clayface, Mr. Freeze, Ra's and Talia) plus the era's signature one-off criminals and con artists.",
    "seasonArcs": [
        {"label": "The run (1997–99)", "arc": "Twenty-four episodes aired alongside Superman: The Animated Series: the holiday anthology 'Holiday Knights', the Nightwing origin 'Old Wounds', the Clayface tragedy 'Growing Pains' and the devastating what-if 'Over the Edge' sit alongside Joker, Freeze and Ra's returns, the Livewire/Harley/Ivy and Batgirl team-up 'Girls' Night Out', and the era's sharp single-part mysteries."},
    ],
    "continuity": "The bridge between Batman: The Animated Series and Batman Beyond: Dick Grayson's graduation to Nightwing, Tim Drake's debut, and the redesigned house style shared with Superman: The Animated Series. In the wider DCAU chronology it is counted as BTAS's third and final season.",
    "legacy": "Prized by fans for sharper writing and adult stakes — 'Over the Edge' and 'Growing Pains' are routinely cited among the best Batman animated episodes ever made — while its radical character redesigns remain the most debated art decision in DCAU history.",
}

B['beyond'] = {
    "show": "Batman Beyond",
    "short": "Beyond",
    "franchise": "DC",
    "years": "1999–2001",
    "aired": "January 10, 1999 – December 18, 2001",
    "network": "Kids' WB",
    "studio": "Warner Bros. Television Animation",
    "creators": "Paul Dini, Bruce Timm & Alan Burnett",
    "episodes": 52,
    "seasons": 3,
    "format": "22-min episodes",
    "tagline": "A new knight, an old ghost, a future Gotham.",
    "premise": "In the Gotham of 2039, Bruce Wayne's war ended decades ago — his heart gave out mid-chase, and he retired behind the walls of Wayne Manor with a cane and his secrets. Enter Terry McGinnis: a hot-headed teenager whose father has been murdered and whose future is being squandered, who steals the last Batsuit to settle the score. Terry expects the police; instead he gets a job offer from the ghost of the world's greatest detective — the suit, the cave, the war. Rookie and old man become the new Batman just as corporate crime lord Derek Powers, glowing with the radiation that makes him Blight, turns Neo-Gotham into his company town.",
    "world": "Neo-Gotham, forty years on: gleaming spires and neon canyons owned by Wayne-Powers, flying cars ferrying executives above a street level that still breeds Jokerz gangs and splicer kids. The Batcave survives as a museum of a dead war; the Batsuit — jet-assisted flight, camouflage, amplified strength — is the answer a gadget future gives to a wired city.",
    "tone": "Cyberpunk teen drama meets legacy noir: the villain-of-the-week engine of BTAS drives stories about corporate crime, body horror (Inque dissolves through walls; splicers rewrite their own DNA) and a high-schooler's double life — while the emotional spine is the Terry-and-Bruce bond: the kid who needs a father and the old man who can never stop coaching.",
    "themes": ["Legacy versus identity", "The old man and the new knight", "Corporate dystopia", "Second chances", "Ghosts of the Bat"],
    "ensemble": "A two-hand core — Terry McGinnis and the aged Bruce Wayne — flanked by Terry's world (girlfriend Dana Tan, hacker best friend Max Gibson, brother Matt, mother Mary) and a next-generation rogues gallery: Blight, Inque, Shriek, Spellbinder, Curaré, the Royal Flush Gang and Kobra, with DCAU legends crossing over — Ra's al Ghul, the future Justice League, and the Joker's terrible legacy in Return of the Joker.",
    "seasonArcs": [
        {"label": "Season 1 (1999)", "arc": "Terry inherits the suit: the pilot 'Rebirth' kills his father and births both the new Batman and Blight, while the season builds the future's rogues — Inque, Shriek, Spellbinder, Curaré and the Royal Flush Gang."},
        {"label": "Season 2 (1999–2000)", "arc": "The world widens — Jokerz street gangs, Kobra's death cult, the children of old villains — and the run's midpoint brings Return of the Joker (2000), the direct-to-video film that reveals what the Joker did to Tim Drake and what it cost the old Batman family."},
        {"label": "Season 3 (2000–01)", "arc": "The legacy season: the future's Justice League drafts Terry in 'The Call', old enemies resurface with old grudges, and the finale 'Unmasked' closes the series on what the Batman symbol means to a child caught in the crossfire."},
    ],
    "continuity": "The future end of the DCAU timeline. Justice League Unlimited revisits this era twice — 'The Once and Future Thing' and 'Epilogue', the latter reframing Terry's whole story as the final chapter of the Batman saga.",
    "legacy": "Three seasons and 52 episodes that won two Emmy Awards and three Annie Awards from nine Emmy and ten Annie nominations. Its cyberpunk reinvention became the template for every future-Batman story since, and Return of the Joker is regarded as one of the finest DC animated films ever made.",
}

B['stas'] = {
    "show": "Superman: The Animated Series",
    "short": "STAS",
    "franchise": "DC",
    "years": "1996–2000",
    "aired": "September 6, 1996 – February 12, 2000",
    "network": "Kids' WB",
    "studio": "Warner Bros. Television Animation",
    "creators": "Developed by Bruce Timm & Alan Burnett",
    "episodes": 54,
    "seasons": 4,
    "format": "22-min episodes",
    "tagline": "The Man of Steel, modernized — Metropolis bright, Luthor dark.",
    "premise": "Metropolis, the City of Tomorrow: Daily Planet reporter Clark Kent hides the world's most powerful man behind horn-rimmed glasses, while self-made genius Lex Luthor owns the city's other great institution, LexCorp. Superman: The Animated Series modernized the Man of Steel's mythos for a new era — Brainiac as the machine that let Krypton die, Darkseid as the god who wants Earth to kneel, Metallo, Toyman, Bizarro and Mr. Mxyzptlk as the impossible rogues — and gave the DCAU its first shared-universe crossovers with Batman.",
    "world": "A Metropolis of shining towers and warm deco light, built to oppose Gotham's noir: the Daily Planet's golden globe, LexCorp's dark tower above it, S.T.A.R. Labs' bleeding edge — and, at the moral center, the Kent farm in Smallville, where an immigrant's values were wired in long before he could fly. Above it all, Apokolips and New Genesis extend the map into the cosmos.",
    "tone": "Wide-screen wonder with hard edges: planetary science fiction grounded by the Kent family and the Planet newsroom, with villains who range from grief-mad scientists to literal gods. Three-part stories played like mini-features, and the show's climaxes carried real casualties — the DCAU's first on-screen death of a beloved ally lands here.",
    "themes": ["The immigrant's two worlds", "Power versus responsibility", "The city's two towers", "Gods among mortals", "Truth as a weapon"],
    "ensemble": "The Planet newsroom core — Lois Lane, Perry White, Jimmy Olsen, Clark — with Lex Luthor as the indispensable antagonist, Brainiac and Darkseid as the cosmic tier, Ma and Pa Kent as the moral heart, and the DCAU's first parade of guest heroes: Batman, Aquaman, the Flash, Green Lantern, Doctor Fate.",
    "seasonArcs": [
        {"label": "Season 1 (1996–97)", "arc": "The three-part pilot 'The Last Son of Krypton' retells the origin with Brainiac as Krypton's betrayer; Luthor's corporate villainy defines the series' ground game; Metallo and Toyman establish the impossible-rogues tone."},
        {"label": "Season 2 (1997–98)", "arc": "The first Batman team-up, 'World's Finest', mints the DCAU crossover; Bizarro, Mr. Mxyzptlk and Livewire complicate the roster as the show alternates comedy, cosmic stakes and corporate crime."},
        {"label": "Season 3 (1998–99)", "arc": "Supergirl arrives ('Little Girl Lost') and the New Gods saga begins: 'Apokolips… Now!' brings Darkseid's war to Earth and takes the DCAU's first beloved ally — a death played for real grief."},
        {"label": "Season 4 (1999–2000)", "arc": "'Legacy' closes the series: Darkseid's brainwashing turns the world against Superman, and the finale is about whether the Man of Steel can earn back humanity's trust — the question the Justice League era will inherit."},
    ],
    "continuity": "The second series of the DCAU: it shares its redesigned house style with The New Batman Adventures (the two aired together as The New Batman/Superman Adventures), trades heroes with Batman repeatedly, and seeds the Justice League era — Darkseid's shadow reaches into Justice League, and its Brainiac becomes the connective villain of Justice League Unlimited.",
    "legacy": "Acclaimed for its writing, voice acting and mature modernization of the Superman mythos, it remains the screen Superman many fans cite as definitive; 'Apokolips… Now!' and 'Legacy' rank with the most powerful hours the DCAU ever produced.",
}

B['jl'] = {
    "show": "Justice League",
    "short": "JL",
    "franchise": "DC",
    "years": "2001–2004",
    "aired": "November 17, 2001 – May 29, 2004",
    "network": "Cartoon Network",
    "studio": "Warner Bros. Animation",
    "creators": "Developed by Bruce Timm",
    "episodes": 52,
    "seasons": 2,
    "format": "22-min episodes",
    "tagline": "Seven heroes. One Watchtower. A whole world to protect.",
    "premise": "When an alien invasion leaves Earth's protectors outmatched, seven of them stay together: Superman, Batman, Wonder Woman, the Flash, Green Lantern, Hawkgirl and the Martian Manhunter form the Justice League, operating from a Watchtower built above the planet. Across two seasons and 52 episodes the founding seven learn to fight as one unit against threats no single city could contain — alien armadas, dark gods, enchanted conspiracies, and each other's secrets.",
    "world": "A shared Earth at last: Gotham's noir, Metropolis's optimism, Themyscira's myths, Thanagar's war fleets and Mars' ghosts all become one map. The orbiting Watchtower is the League's home and the show's engine — any city, any mythology, any world in a single episode, with the whole DCAU's continuity to draw on.",
    "tone": "Widescreen superhero opera written as a workplace drama of gods: clashing methods (Batman's plans within plans, Superman's burden, Hawkgirl's soldier's bluntness), slow-burning secrets, and multi-part epics that give every story room to breathe. The humor lives in the Flash; the dread lives in what the League could become.",
    "themes": ["A team of strangers becoming a family", "Secrecy versus trust", "Power at planetary scale", "What the League could become", "The cost of standing watch"],
    "ensemble": "A seven-hand core with sharply separated archetypes — the paragon, the detective, the warrior princess, the speedster, the soldier, the cop, the last Martian — rotating against the era's threats: Lex Luthor's schemes, Vandal Savage's rewritten history, the Injustice Gang, the android A.M.A.Z.O., and the Thanagarian war machine of the finale 'Starcrossed'.",
    "seasonArcs": [
        {"label": "Season 1 (2001–02)", "arc": "The League forms against an alien conspiracy ('Secret Origins') and learns to be a team: the Injustice Gang assembles, Wonder Woman's rogue enemies run riot in 'Fury', and the finale 'The Savage Time' drops the seven into a rewritten World War II."},
        {"label": "Season 2 (2003–04)", "arc": "The formula sharpens: 'A Better World' shows the Justice Lords — the League's own tyrant mirrors; 'Hereafter' buries and un-buries Superman; 'Comfort and Joy' gives the gods a Christmas — building to 'Starcrossed', the three-part finale where Hawkgirl's people invade Earth and the League pays the price of her secret."},
    ],
    "continuity": "Seventh series of the DCAU and its connective tissue: a sequel to Batman: The Animated Series and Superman: The Animated Series, a prequel to Batman Beyond, and the direct predecessor of Justice League Unlimited.",
    "legacy": "'A Better World' and 'Starcrossed' remain high-water marks of American action animation, and the founding-seven roster defined the Justice League for a generation. The show proved an ensemble super-team could carry serialized adult drama — its success led directly to the expanded Justice League Unlimited.",
}

B['jlu'] = {
    "show": "Justice League Unlimited",
    "short": "JLU",
    "franchise": "DC",
    "years": "2004–2006",
    "aired": "July 31, 2004 – May 13, 2006",
    "network": "Cartoon Network (Toonami)",
    "studio": "Warner Bros. Animation",
    "creators": "Developed by Bruce Timm",
    "episodes": 39,
    "seasons": 3,
    "format": "22-min episodes",
    "tagline": "Sixty heroes, one tower, and the question of who watches them.",
    "premise": "Two years after the Thanagarian invasion, the League goes public and goes big: dozens of new heroes — Green Arrow, the Question, Black Canary, Supergirl, Booster Gold, Huntress, Captain Atom — join the founders as a Justice League Unlimited, with a bigger Watchtower and teleporters that can put any hero anywhere on Earth in seconds. Scale breeds suspicion: the Cadmus arc asks who polices the League, as Amanda Waller's government project builds its own weapons — Doomsday, Galatea — to match the gods in the tower, and Lex Luthor waits at the center of the maze.",
    "world": "The whole DC Universe, finally: any hero can headline any episode — a street-level vigilante one week, a cosmic paladin the next — linked by the Metropolis Watchtower's teleport tubes. Beneath it, the shadows where the season lives: Cadmus's labs, the Question's conspiracy corkboard, Luthor's presidential campaign, and the borders of Heaven, Apokolips and the Legion of Doom's swamp headquarters.",
    "tone": "An anthology with a serialized spine: standalone spotlights (Booster Gold in 'The Greatest Story Never Told', the Question and Supergirl in 'Fearful Symmetry') feed a season-length political thriller about power, accountability and trust — culminating in the darkest conspiracy story mainstream animation ever aired.",
    "themes": ["Who watches the watchmen", "Power and accountability", "The B-list deserves the spotlight", "Old soldiers, new gods", "Redemption of the irredeemable"],
    "ensemble": "The founders stay the spine, but the bench is the engine: Green Arrow as the League's conscience, the Question as its conspiracy mind, Black Canary and Huntress as its street fighters, Supergirl as its troubled heir, Amanda Waller as its necessary antagonist, and Luthor as its final threat — with the Legion of Doom uniting the villain side for the last act.",
    "seasonArcs": [
        {"label": "Season 1 (2004–05)", "arc": "The expanded League debuts: Green Arrow is drafted in 'Initiation', spotlights rotate through the bench (Booster Gold, the Question, Doctor Fate), and Cadmus seeds itself — a superhuman arms race run by Amanda Waller from the shadows."},
        {"label": "Season 2 (2005–06) · the Cadmus arc", "arc": "The masterpiece: the Question hunts the League's own worst-case scenario, Waller's program escalates from Doomsday to Galatea to open superhuman war, and 'Divided We Fall' ends it with Luthor and Brainiac fused — the founders standing down to answer for what the League has become."},
        {"label": "Season 3 (2005–06) · the Legion of Doom", "arc": "A villains'-eye season: Grodd's Legion of Doom gathers the DCAU's whole rogue census under one skull ship, until Luthor's mutiny resurrects Darkseid — and 'Destroyer' ends the series with the League and the Legion fighting back to back for Earth."},
    ],
    "continuity": "Direct sequel to Justice League, picking up about two years after 'Starcrossed', and the closing chapter of the DCAU's televised timeline — 'Epilogue' flashes forward to tie the whole saga to Batman Beyond.",
    "legacy": "The Cadmus season is widely held to be the high-water mark of the entire DCAU — a political thriller about power and accountability hidden inside a superhero anthology — and 'Epilogue' reframed the Bat-saga across two generations. 'Destroyer' closed fourteen years of continuous animated universe in style.",
}

B['batman2004'] = {
    "show": "The Batman (2004)",
    "short": "The Batman",
    "franchise": "DC",
    "years": "2004–2008",
    "aired": "September 11, 2004 – March 8, 2008",
    "network": "Kids' WB · Cartoon Network",
    "studio": "Warner Bros. Animation",
    "creators": "Developed by Michael Goguen & Duane Capizzi",
    "episodes": 65,
    "seasons": 5,
    "format": "22-min episodes",
    "tagline": "A young Batman, a new Gotham — the war before the legend.",
    "premise": "Year three of Bruce Wayne's war on crime: still in his twenties, armed with Wayne Industries tech and backed by Alfred, the young Batman patrols a Gotham where the old mob is being swept aside by a wave of costumed villains who seem to rise in answer to the Bat himself — a dreadlocked, barefoot Joker, a young rogue of a Penguin, a feral, armored Mr. Freeze. On his trail are GCPD detectives Ethan Bennett and Ellen Yin, hunting both sides of the mask, until Bennett's tragedy creates the show's own Clayface. Season by season the family grows — Batgirl, then Robin — and so does the world: Superman, the Justice League, and threats that outgrow one city.",
    "world": "A younger, sharper Gotham: Jeff Matsuda's angular designs (from the Jackie Chan Adventures school) give the city manga-inflected energy — rooftop bike chases, Wayne Tower's labs, a Batcave that plays like a gadget playground. Crime evolves season by season, from mob money through themed villainy to full superhuman invasion.",
    "tone": "Fast, kinetic and teen-forward — a Saturday-morning action show with real stakes underneath: Ethan Bennett's fall, the loneliness of a hero who starts with no allies, the slow lesson that trust is not weakness. Lighter than BTAS on its face, more serialized than its reputation suggests.",
    "themes": ["The mask creates its own enemies", "Trust learned the hard way", "A hero who starts alone", "Gotham's next generation", "Reinvention over reverence"],
    "ensemble": "A compact core — the young Batman and Alfred, joined later by Batgirl and Robin — ringed by radically redesigned rogues (Joker, Penguin, Riddler, Mr. Freeze, Bane, Clayface, Harley Quinn), GCPD foils (Ethan Bennett, Ellen Yin, Chief Rojas), and from season three on the wider DC Universe: Superman, Green Arrow, the Flash, Martian Manhunter and the Justice League.",
    "seasonArcs": [
        {"label": "Seasons 1–2 (2004–06)", "arc": "The year-three premise: the new rogues rise while the GCPD hunts the Bat as vigilante number one — Ethan Bennett's Clayface origin is the emotional spine, and Ellen Yin's slow turn from hunter to ally is the trust arc."},
        {"label": "Season 3 (2005–06)", "arc": "Barbara Gordon joins the war as Batgirl, the rogues gallery widens, and the direct-to-video The Batman vs. Dracula (2005) takes the show gothic for a feature-length night."},
        {"label": "Season 4 (2006–07)", "arc": "The family completes: Dick Grayson arrives as Robin, Batgirl steps into her own, and the Joker and Harley return as the era's defining horror show."},
        {"label": "Season 5 (2007–08)", "arc": "The Justice League era: Superman's two-part team-up, full League membership, and the series finale 'Lost Heroes', in which the alien Joining steals the powers of every hero on Earth — the loner's war finally becomes the world's."},
    ],
    "continuity": "Deliberately its own continuity: a reimagining outside the DC Animated Universe that borrowed freely from the comics, the Burton/Schumacher films and Batman: The Animated Series alike, standing beside them as an alternate take on the young Batman.",
    "legacy": "Six Daytime Emmy Awards across its run make it one of the most-decorated Batman animated series. Its Jeff Matsuda designs and kinetic action won a younger generation, and its villain redesigns remain among the boldest ever put on screen.",
}

B['spiderman'] = {
    "show": "Spider-Man (1994)",
    "short": "Spider-Man",
    "franchise": "Marvel",
    "years": "1994–1998",
    "aired": "November 19, 1994 – January 31, 1998",
    "network": "Fox Kids",
    "studio": "Marvel Films Animation",
    "creators": "Story-edited by John Semper Jr.",
    "episodes": 65,
    "seasons": 5,
    "format": "22-min episodes",
    "tagline": "The most serialized superhero saga of the '90s — one web, five sagas.",
    "premise": "Peter Parker, nineteen, is in his second year at Empire State University: single, broke, shooting photos of his own alter ego for the Daily Bugle, and still paying for the uncle his selfishness cost. Spider-Man (1994) follows the web-slinger through five seasons of escalating serialized sagas — the Kingpin's hidden empire, the Osborn family's secrets, an alien symbiote and its offspring, and wars across dimensions — anchored by Peter's on-off romances with Mary Jane Watson and Felicia Hardy.",
    "world": "A New York of rooftops and newsrooms: the Daily Bugle, where J. Jonah Jameson funds a one-man crusade against Spider-Man; Wilson Fisk's 'legitimate' empire of skyscrapers and skeletons; ESU's labs, where the Neogenic Recombinator keeps rewriting Peter's biology; a Statue of Liberty built for rooftop heart-to-hearts. The wider Marvel Universe drifts through in cameos and crossovers — the X-Men, Daredevil, Doctor Strange, Captain America, the Fantastic Four — years before that was the norm.",
    "tone": "Soap-opera serialization under Saturday-morning rules: with Fox's broadcast standards keeping the violence bloodless, the drama does the damage — rescues, reveals, reversals and cliffhangers, every season one continuous story rather than a string of episodes. Beneath the wisecracks, Peter's life is a running lesson that power costs everything you love.",
    "themes": ["With great power…", "The double life's tax", "A city that hates its protector", "Everybody has a secret identity", "Fate as a soap opera"],
    "ensemble": "Peter's triangle — Mary Jane Watson and Felicia Hardy, the socialite who becomes the Black Cat — beside the Bugle crew (Jameson, Robbie Robertson, Eddie Brock, whose grudge mints Venom), facing the Kingpin's empire and the full classic rogues gallery: Green Goblin, Doctor Octopus, the Lizard, Venom and Carnage, the Hobgoblin, Mysterio, Kraven, the Scorpion, the Chameleon — with Marvel guest heroes in the wings.",
    "seasonArcs": [
        {"label": "Season 1 (1994–95)", "arc": "The Kingpin's shadow empire and the Osborn legacy surface; the three-part 'The Alien Costume' brings the symbiote to Earth and births Venom — a season-long build to Spider-Man's greatest enemy."},
        {"label": "Season 2 (1995–96) · 'The Neogenic Nightmare'", "arc": "One continuous arc: the mutating Spider-Man grows six arms and devolves into the Man-Spider while Blade and the Punisher hunt the 'monster' through Manhattan's nights."},
        {"label": "Season 3 (1996) · 'Sins of the Fathers'", "arc": "Madame Web appears to test Spider-Man toward his destiny; the Green Goblin's secrets detonate through Harry Osborn's grief, and the finale 'Turning Point' costs Peter the real Mary Jane."},
        {"label": "Season 4 (1997) · 'Partners in Danger'", "arc": "The Black Cat saga: Felicia Hardy gains her powers and her debts, and the Kingpin's family secrets surface as the serialization keeps tightening."},
        {"label": "Season 5 (1997–98) · the final year", "arc": "Three sagas close the run: 'Six Forgotten Warriors' (Captain America and the warriors of World War II), 'Secret Wars' (the Beyonder's battleworld, where Spider-Man leads a team of heroes) and 'Spider Wars' (a multiverse of Spider-Men against Spider-Carnage). The series ends unresolved — Madame Web carries Peter away to find Mary Jane — canceled before the planned finale."},
    ],
    "continuity": "Marvel's parallel animated universe of the '90s: it crossed over with X-Men: The Animated Series and shared its New York with its own versions of Daredevil, Doctor Strange, the Punisher, Captain America and the Fantastic Four.",
    "legacy": "Sixty-five episodes across five fully serialized seasons — the most ambitious continuous storyline of Marvel's animated era, produced by Marvel Films Animation and animated by TMS-Kyokuichi. Its cliffhanger ending remains one of animation's great unresolved finales, and its serialized, soap-opera DNA is visible in every animated Spider-Man since.",
}

# sanity: backward-compat keys + length rules the consumers depend on
for k, v in B.items():
    assert v.get('show') and v.get('premise'), k
    assert len(v['premise']) > 100, f'{k} premise too short for LLM grounding'
    assert len(v['premise']) <= 1400, f'{k} premise too long'
    for f in ('world', 'tone', 'ensemble', 'continuity', 'legacy', 'tagline'):
        assert v.get(f), f'{k}.{f} missing'
    assert isinstance(v['themes'], list) and 3 <= len(v['themes']) <= 6, k
    assert v['seasonArcs'] and all(s.get('label') and s.get('arc') for s in v['seasonArcs']), k
    assert v['episodes'] > 0, k

out = 'scraper/data/show-bibles.json'
with open(out, 'w') as f:
    json.dump(B, f, indent=1, ensure_ascii=False)
    f.write('\n')
print(f'wrote {out}: {len(B)} bibles —', ', '.join(f'{k}({v["episodes"]} eps)' for k, v in B.items()))
