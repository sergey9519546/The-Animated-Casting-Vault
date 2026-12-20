#!/usr/bin/env python3
"""Extend films.json with researched story bibles + 4 new films.

PRESERVATION POLICY (user directive): everything that already exists stays
byte-value-identical — the two wiki-aggregate-integrated films (motp,
subzero) keep every field; we only APPEND a "bible" object to each. The
four new films (rotj, motb, bvd, brainiac) are additive entries with full
research: production facts verified against Wikipedia records (fetched
this session into /tmp/film-*.json), plots grounded in the Wikipedia plot
sections, cast slugs verified against the vault (characters-merged.json
imgSlug assignment). No voice-actor references anywhere (project policy).
"""
import json

PATH = 'scraper/data/films.json'

with open(PATH) as f:
    data = json.load(f)

films = {f_['id']: f_ for f_ in data['films']}
assert set(films) == {'motp', 'subzero'}, films.keys()

# ---------------------------------------------------------------- bibles
# Appended to the two existing films — existing fields untouched.
films['motp']['bible'] = {
    "directors": "Eric Radomski & Bruce Timm",
    "writers": "Alan Burnett, Paul Dini, Martin Pasko & Michael Reaves",
    "music": "Shirley Walker",
    "runtime": "76 minutes",
    "released": "December 25, 1993 · theatrical",
    "world": "The film doubles the series' noir Gotham with its buried past. The present-day half is dark-deco Gotham at its most nocturnal — smoke-filled supper clubs, council offices bought with mob money, crime scenes under dirigibles. The flashbacks route through a younger, softer city: Beaumont's lakefront money, the grave where Bruce's vow was made, and the World's Fair grounds built for a future that never arrived — which the finale burns to the ground.",
    "tone": "A noir tragedy wearing a cape. The frame story is a murder mystery — a cloaked avenger executing retired gangsters while the police blame Batman — but the flashbacks play as a romance: Bruce's one attempt at a normal life, and the moment the cowl won. It remains the DCAU's most adult emotional register: grief, choice, and a villain reveal that lands as a heartbreak.",
    "themes": [
        "The vow versus love",
        "The mob's old order fathers the freaks",
        "A hero framed by his own silhouette",
        "Vengeance that costs the avenger everything",
    ],
    "ensemble": "Built as a two-hander with a ghost at its center: Bruce and Andrea, each doubled by a masked alter ego — Batman and the Phantasm — while the Joker arrives late as the old mob's loose end, the contract killer the new Gotham was already growing. Arthur Reeves sells out his benefactor for campaign money; Carl Beaumont's flight from the Valestra debt is the tragedy's engine; and the aging gangsters complete a tight noir cast where everyone is compromised.",
    "acts": [
        {
            "label": "Act 1 — The specter",
            "arc": "Retired gangsters from the old Valestra mob start dying under a cloaked figure's scythe-hand, and the police, catching Batman at a crime scene, brand him the killer. Flashbacks open ten years back: young Bruce, already sworn to his war on crime, meets Andrea Beaumont and dares to imagine a life without the cowl — until her father's debts force the Beaumonts to vanish.",
        },
        {
            "label": "Act 2 — The grave of the fair",
            "arc": "Bruce works the murders as Andrea resurfaces in Gotham, and the two timelines braid: the proposal, Carl Beaumont's flight from the Valestra debt, the night Bruce stood at his parents' grave and re-chose the vow. Councilman Arthur Reeves is exposed as the man who sold the Beaumonts' hiding place for campaign funds — and the Phantasm is unmasked as Andrea, her father's murder forging her grief into a blade.",
        },
        {
            "label": "Act 3 — The last laugh",
            "arc": "The Joker — the gang's retired hitman, and the film's link between the mob era and the costumed one — takes the Valestra bounty on the Phantasm and burns down the abandoned World's Fair to draw her out. Batman saves Andrea from the fire and offers her a way back; she chooses the Phantasm's road instead and vanishes into the smoke with the Joker's laughter collapsing behind her.",
        },
    ],
    "continuity": "The first film of the DC Animated Universe and the only one to receive a theatrical release. Set within Batman: The Animated Series' run, it retro-fits Bruce's one great romance into series continuity — Andrea Beaumont is the reason the cowl never came off — and seals the mythology that the mob city of Thorne and Stromwell gave birth to the costumed rogues.",
    "legacy": "A box-office disappointment on release that became the critical gold standard for animated Batman — routinely cited, decades on, as one of the best Batman films ever made and the proof that the series' noir instincts could carry feature length. Its flashback structure and operatic score set the template for every DCAU film that followed.",
}

films['subzero']['bible'] = {
    "directors": "Boyd Kirkland",
    "writers": "Boyd Kirkland & Randy Rogel",
    "music": "Michael McCuistion",
    "runtime": "66 minutes",
    "released": "March 17, 1998 · direct-to-video",
    "world": "Two climates in one film. The first is the crystal solitude of Freeze's Arctic refuge — a crashed research station kept running by scavenged machinery and one man's grief, with Nora asleep at its center. The second is a Gotham in mid-thaw: hospital corridors, dive bars, oil rigs off the coast — the ordinary warm world Freeze has been exiled from. The collision of the two is the whole plot.",
    "tone": "An elegy with an action spine. Where other villains plot conquest, Mr. Freeze simply refuses to lose his wife twice — the horror of the film (a kidnapped Barbara Gordon prepped as an involuntary organ donor) is inseparable from its tenderness. The series' most sympathetic monster got its most sympathetic film.",
    "themes": [
        "Love that refuses death's verdict",
        "The monster who grieves",
        "A captive who refuses to be a victim",
        "Science as devotion and as theft",
    ],
    "ensemble": "A chamber piece orbiting three poles: Freeze, the mourning husband; Barbara Gordon, kidnapped for her compatible tissue and resourceful enough to nearly free herself before the rescue arrives; and Batman and Robin racing the thaw clock. Koonak, Freeze's adopted Inuit ward, is the story's quiet conscience — and Nora, asleep for the whole film, is its reason.",
    "acts": [
        {
            "label": "Act 1 — The thaw",
            "arc": "A submarine's collapse cracks Freeze's Arctic refuge and floods Nora's cryonic chamber; her disease resumes. Freeze calculates that only an immediate organ transplant can save her — and that Batgirl's tissue is compatible. His salvage crew snatches Barbara from a dinner in Gotham.",
        },
        {
            "label": "Act 2 — The donor",
            "arc": "Barbara wakes aboard an oil rig converted into a surgery and works her captors, playing Freeze's hired men against each other while Batman and Robin trace the Arctic wreckage to the rig. Freeze, keeping faith with a promise made to a dying woman, refuses to hear what the procedure actually means.",
        },
        {
            "label": "Act 3 — The sinking",
            "arc": "The rig burns and goes down as the rescue converges. Freeze lets Barbara go and dives for Koonak when the flooding takes the boy, choosing Nora's capsule over his own escape. The epilogue delivers the film's mercy: Nora is cured at last, and Freeze — believed lost in the Arctic sea — hears the news that his wife will live.",
        },
    ],
    "continuity": "The second DCAU film, produced as a marketing tie-in with 1997's live-action Batman & Robin but untouched by it. The story slots between the end of Batman: The Animated Series and the start of The New Batman Adventures, carrying the original Freeze design forward — and Nora's cure here closes the arc his series episodes opened.",
    "legacy": "Winner of the Annie Award for Best Home Video Animation — the DCAU's first feature trophy — and the fan-consensus proof that a villain's movie could outclass its live-action twin. Freeze's arc here remains the character's definitive ending for much of the fandom.",
}

# ------------------------------------------------------------- new films
data['films'].append({
    "id": "rotj",
    "title": "Batman Beyond: Return of the Joker",
    "year": 2000,
    "show": "beyond",
    "format": "Direct-to-video film · two cuts",
    "sortOrder": 3,
    "source": "https://en.wikipedia.org/wiki/Batman_Beyond:_Return_of_the_Joker",
    "logline": "The Joker returns to a Gotham forty years older — and the secret of how he died, buried with Robin, is the one case Bruce Wayne never solved.",
    "premise": "Neo-Gotham, c. 2040: a Jokerz splinter crew — Bonk, Chucko, Ghoul, Woof, the Dee-Dee twins — steals military-grade hardware under orders from a boss no one believed could exist: the Joker, dead for forty years and suddenly, impossibly young. Terry McGinnis's Batman is hunted through every layer of the investigation — the Jokerz, a Wayne Enterprises executive who conspired against Bruce, and finally the truth Barbara Gordon has kept since the night Robin disappeared: the Joker tortured Tim Drake into a copy of himself, and died for it. The return is not a resurrection but an inheritance — a stolen Cadmus microarray buried behind Tim's ear, rewriting its host back into the Clown Prince of Crime.",
    "cast": [
        {"slug": "batman-terry-mcginnis", "name": "Batman / Terry McGinnis", "role": "lead",
         "note": "The new Batman fighting a ghost he never met — and winning by playing the Joker's vanity instead of Bruce's war"},
        {"slug": "joker", "name": "Joker", "role": "lead",
         "note": "Back from the grave as a body-snatching contingency plan — the DCAU's darkest final act"},
        {"slug": "robin-tim-drake", "name": "Robin / Tim Drake", "role": "lead",
         "note": "The Robin who broke; the film's wound and its hostage"},
        {"slug": "commissioner-barbara-gordon", "name": "Commissioner Barbara Gordon", "role": "lead",
         "note": "Kept the secret for forty years; hands Terry the truth Bruce wouldn't"},
        {"slug": "dana-tan", "name": "Dana Tan", "role": "support",
         "note": "Terry's girlfriend, attacked to prove the Joker knows all his secrets"},
        {"slug": "harley-quinn-harleen-quinzel", "name": "Harley Quinn / Harleen Quinzel", "role": "support",
         "note": "The flashback's co-villain — and the epilogue's punchline, bailing her granddaughters out of jail"},
        {"slug": "mary-mcginnis", "name": "Mary McGinnis", "role": "oneshot",
         "note": "Terry's mother; the household the Joker's poison reaches into"},
        {"slug": "ace", "name": "Ace", "role": "oneshot",
         "note": "Bruce's Great Dane — the finale's four-legged cavalry"},
        {"slug": "bonk", "name": "Bonk", "role": "oneshot",
         "note": "The splinter crew's hothead, shot by the Joker to discipline the rest"},
        {"slug": "chucko", "name": "Chucko", "role": "oneshot",
         "note": "The giggling strategist of the splinter crew"},
        {"slug": "ghoul", "name": "Ghoul", "role": "oneshot",
         "note": "The crew's horror-movie pastiche"},
        {"slug": "woof", "name": "Woof", "role": "oneshot",
         "note": "The spliced hyena enforcer"},
        {"slug": "dee-dee", "name": "Dee Dee", "role": "oneshot",
         "note": "Twin acrobats with a family secret in the epilogue"},
        {"slug": None, "name": "Jordan Pryce", "role": "support",
         "note": "Wayne Enterprises executive who conspired with the Joker against Bruce"},
    ],
    "bible": {
        "directors": "Curt Geda",
        "writers": "Paul Dini",
        "music": "Kristopher Carter",
        "runtime": "75 min (edited cut) · 78 min (original cut)",
        "released": "December 12, 2000 (edited) · April 23, 2002 (original)",
        "world": "Batman Beyond's neo-Gotham at its most haunted: the glittering McGinnis-era city above, and beneath it the wrecked continuity it was built on — the abandoned Arkham Asylum where the Joker died, the Batcave's memorial cases, a telecommunications grid the Joker can hijack from a dead man's skull. The past isn't backstory here; it's the crime scene.",
        "tone": "The DCAU's darkest hour. The present-day plot is a hard action mystery, but the flashback — the Joker's three-week torture of Tim Drake, staged in a ruined Arkham — is straight horror, and the film trusts both registers. It is also, against all odds, a coming-of-age story: the film where Terry stops being the new Batman and becomes Batman, by refusing to fight the Joker the way Bruce always did.",
        "themes": [
            "Inherited trauma",
            "The joke that refuses to die",
            "Mentors and the children they spend",
            "Identity as territory — whose body, whose life",
            "The city that forgot, and the two who couldn't",
        ],
        "ensemble": "A relay across generations: Terry's Batman carries the present while the flashback hands the past to Bruce, Barbara, Tim and the Joker. The Jokerz splinter crew gives the new Gotham its own grotesques; Dana and Mary McGinnis are the stakes made flesh; Ace the Great Dane gets the film's best rescue. And the late epilogue — an aged Harley Quinn bailing the Dee-Dee twins out of jail — closes the loop with the DCAU's signature mix of gag and gallows.",
        "acts": [
            {
                "label": "Act 1 — The impossible return",
                "arc": "The Jokerz splinter crew's hardware thefts are interrupted by Batman, and their boss reveals himself: the Joker, young, sharp, and four decades dead by every official record. He poisons Bruce and his dog, ambushes Terry's girlfriend, and demonstrates that he knows the Wayne household's secrets — all of them.",
            },
            {
                "label": "Act 2 — The buried truth",
                "arc": "Bruce recovers under Terry's antidote and shuts him out; Barbara finally unseals the file. The flashback: the Joker's abduction of Tim Drake, three weeks of torture and drugs that carved a copy of the clown out of Robin, and the final night in ruined Arkham when the boy's brief return to sanity killed the Joker instead of the Batman. They buried him beneath the asylum; Tim never fully came home.",
            },
            {
                "label": "Act 3 — The host",
                "arc": "Terry cross-references the Jokerz thefts into an uplink-jammer aimed at a laser-armed military satellite and walks into the trap at an abandoned candy factory. The Joker's return is unmasked as theft of a body: a genetic microarray hidden behind Tim's ear, rewriting its host. Terry wins the DCAU's most personal final battle by fighting as himself — taunting the Joker's vanity into sloppiness and burning the chip with the clown's own joy buzzer as the lair detonates.",
            },
        ],
        "continuity": "The third DCAU film, set after Batman Beyond's third and final season. The torture flashback is placed after Dick Grayson's departure for Blüdhaven; the microarray's origin was later attributed, in Justice League Unlimited's 'Epilogue', to technology the Joker stole from Project Cadmus — retroactively stitching the film into the Cadmus arc.",
        "legacy": "Released to video in an edited cut that softened the flashback for a children's market; the campaign that followed made the uncut original's 2002 release a landmark event — the DCAU's cause célèbre, and for many viewers its single darkest and best story. It remains the definitive Batman Beyond text: the film that argues inheritance is a choice.",
    },
})

data['films'].append({
    "id": "motb",
    "title": "Batman: Mystery of the Batwoman",
    "year": 2003,
    "show": "tnba",
    "format": "Direct-to-video film · 74 min",
    "sortOrder": 4,
    "source": "https://en.wikipedia.org/wiki/Batman:_Mystery_of_the_Batwoman",
    "logline": "A new Batwoman is hunting Gotham's arms dealers with lethal hardware and no code — and every woman Bruce Wayne gets close to is a suspect.",
    "premise": "A Batwoman is raiding the Penguin and Rupert Thorne's smuggling operation — a weapons pipeline to Kasnia guarded by gangster Carlton Duquesne — and she kills without Batman's code. Bruce's investigation narrows to three women: Kathy Duquesne, the crime boss's daughter; Rocky Ballantine, the Wayne Tech engineer whose stolen gadgets arm the mystery woman; and GCPD detective Sonia Alcana, who knows the shipment schedules too well. The reveal is the film's real mystery: there are three Batwomen, one costume and a shared grudge — and the bomb Kathy plants on the arms ship forces Batman to save the operation's architect from her own war.",
    "cast": [
        {"slug": "batman-bruce-wayne", "name": "Batman / Bruce Wayne", "role": "lead",
         "note": "Detective and suspect-collector — dating one Batwoman while hunting all three"},
        {"slug": "kathy-duquesne", "name": "Kathy Duquesne", "role": "lead",
         "note": "The financier — a mob daughter avenging the mother her father's war cost her"},
        {"slug": "sonia-alcana", "name": "Sonia Alcana", "role": "lead",
         "note": "The GCPD detective who invented the persona — a girl Batman saved nine years ago"},
        {"slug": "rocky-ballantine", "name": "Rocky Ballantine", "role": "lead",
         "note": "The Wayne Tech engineer whose gadgets arm the Batwoman — and whose fiancé the Penguin framed"},
        {"slug": "robin-tim-drake", "name": "Robin / Tim Drake", "role": "support",
         "note": "Backup on the raids; the film's one warm subplot, orbiting Rocky"},
        {"slug": "penguin-oswald-cobblepot", "name": "Penguin / Oswald Cobblepot", "role": "support",
         "note": "The pipeline's seller — merchandising death to Kasnia"},
        {"slug": "rupert-thorne", "name": "Rupert Thorne", "role": "support",
         "note": "His partner in the trade; burned down Sonia's family store a lifetime ago"},
        {"slug": "carlton-duquesne", "name": "Carlton Duquesne", "role": "support",
         "note": "Muscle for the pipeline; chooses his daughter over the mob at the end"},
        {"slug": "bane", "name": "Bane", "role": "support",
         "note": "The outsourced enforcer; unmasks Kathy, then takes the fall into the Gotham River"},
    ],
    "bible": {
        "directors": "Curt Geda",
        "writers": "Michael Reaves",
        "music": "Lolita Ritmanis",
        "runtime": "74 minutes",
        "released": "October 21, 2003 · direct-to-video",
        "world": "The New Batman Adventures' leaner, cleaner Gotham in peacetime mode: nightclubs and art galleries, Wayne Tech labs, the freighter lanes out past international waters. The noir here is white-collar — the villains are businessmen moving weapons by the ton, and the horror is a shipping manifest rather than a monster.",
        "tone": "A romantic mystery-comedy with a hard little core. The whodunit structure lets Batman be a detective outpaced by the women around him, and the film keeps a light touch — banter, dates, red herrings — right up to the question it actually wants to ask: what does Batman do when the vigilante is right about the target and wrong about the method?",
        "themes": [
            "Three wrongs, one mask",
            "The code versus the grudge",
            "Batman's blind spot for the women he loves",
            "Crime as a family business",
        ],
        "ensemble": "Built as a shell game: three suspects — the crime princess, the gadgeteer, the cop — trading one costume and one alibi while Batman plays the straight man to his own case. The Penguin and Thorne are the trade's board of directors; Carlton Duquesne is the muscle with a daughter to lose; Bane arrives as outsourced cruelty and leaves as the punchline.",
        "acts": [
            {
                "label": "Act 1 — The code breaker",
                "arc": "A new Batwoman hits the Penguin and Thorne's arms operation with hardware that shouldn't exist and a willingness to kill that Batman won't tolerate. Bruce's suspect list assembles itself through his social life: Kathy Duquesne on a date, Rocky Ballantine at Wayne Tech, Sonia Alcana at his shoulder on a GCPD stakeout.",
            },
            {
                "label": "Act 2 — Three alibis",
                "arc": "Each suspect's grudge surfaces — the Penguin framed Rocky's fiancé, Thorne burned Sonia's family out of their store, Carlton's gang war killed Kathy's mother — and each woman has a night she couldn't have been Batwoman. The Penguin imports Bane to end the raids, and the smuggling operation moves to a freighter in international waters.",
            },
            {
                "label": "Act 3 — The ship",
                "arc": "The reveal: all three women, one rotating Batwoman. Kathy plants a bomb on the arms ship and is unmasked by Bane; Batman saves her from her own demolition as the operation sinks. The fallout splits evenly — Sonia takes the fall and resigns, Rocky's fiancé is exonerated on Batman's evidence, Carlton turns state's witness, and Kathy drives off with Bruce.",
            },
        ],
        "continuity": "The fourth DCAU film, built on The New Batman Adventures' designs and set in that era's Gotham — Batman and Tim Drake's Robin, with Barbara Gordon's Batgirl away at college in the background. It plays as a late, light TNBA adventure: no continuity bombs, just the era's tone at feature length.",
        "legacy": "A minor entry by DCAU standards — no controversy, no awards — but a durable fan favorite for its structural trick and its answer to the genre's oldest question. The Batwoman mystery works because the answer is 'all of them.'",
    },
})

data['films'].append({
    "id": "bvd",
    "title": "The Batman vs. Dracula",
    "year": 2005,
    "show": "batman2004",
    "format": "Direct-to-video film · 84 min",
    "sortOrder": 5,
    "source": "https://en.wikipedia.org/wiki/The_Batman_vs._Dracula",
    "logline": "The Batman's sleek young Gotham gets a monster from an older book: Count Dracula wakes in a Gotham crypt, and the city's lost souls start multiplying.",
    "premise": "A cemetery crypt, a treasure hunt and a drop of the Penguin's blood wake Count Dracula in modern Gotham — the vampire lord who once ruled Transylvania, now hunting a new kingdom. The city's missing persons — the 'Lost Ones' — become a spreading plague of the undead; the press blames the bat-like figure in the eyewitness reports; and the vampire works his way into Bruce Wayne's own guest list under the borrowed name 'Alucard,' courting Vicki Vale and planning to resurrect his lost bride Carmilla from her soul. To fight something he cannot out-punch, the year-three Batman has to become something he isn't yet: a researcher, a strategist, and finally a man who kills what cannot be cured.",
    "cast": [
        {"slug": "batman-bruce-wayne", "name": "Batman / Bruce Wayne", "role": "lead",
         "note": "The year-three Batman versus the one enemy genuinely older and darker than him"},
        {"slug": "dracula", "name": "Dracula", "role": "lead",
         "note": "The vampire king himself — courteous, ancient, utterly predatory"},
        {"slug": "vicki-vale", "name": "Vicki Vale", "role": "lead",
         "note": "The reporter Dracula wants for his bride's resurrection — and the date Bruce keeps missing"},
        {"slug": "joker", "name": "Joker", "role": "support",
         "note": "Falls into vampiric servitude; his infected blood becomes the antidote's recipe"},
        {"slug": "penguin-oswald-cobblepot", "name": "Penguin / Oswald Cobblepot", "role": "support",
         "note": "The accidental gravedigger — ends the film rich, freed, and arrested anyway"},
        {"slug": "alfred-pennyworth", "name": "Alfred Pennyworth", "role": "support",
         "note": "Field researcher on Carmilla and the sunlight weakness; the film's most courageous injection"},
    ],
    "bible": {
        "directors": "Michael Goguen",
        "writers": "Duane Capizzi",
        "music": "Thomas Chase Jones",
        "runtime": "84 minutes",
        "released": "October 18, 2005 (DVD) · October 22, 2005 (TV)",
        "world": "The Batman's red-lined, sharp-angled Gotham — skate plazas and glass towers — invaded by the oldest Gotham of all: fog, crypts, catacombs beneath the cemetery, a vampire's gothic Europe smuggled in piece by piece. The style clash is the film's whole visual argument: modern design meets Universal Horror.",
        "tone": "Genuine horror, not horror-flavored action. The series' bright kinetic style goes nocturnal: hypnotized servants, a plague of disappearances, a courtship that is really a haunting. It skews younger than the DCAU films but plays meaner than its own series — Dracula bites on screen, and the cure costs blood.",
        "themes": [
            "The bat versus the vampire — the dark mirror",
            "Predator and protector",
            "A city that fears its protector",
            "Curing the victims, killing the source",
        ],
        "ensemble": "A monster-movie configuration: the ancient, courteous Dracula at the center; Joker and Penguin as his competing unintentional servants — one enslaved by the bite, one by hypnosis; Vicki Vale as the prize and the byline; and Alfred, the film's secret weapon, doing the folklore research on Carmilla Karnstein while Batman builds the arsenal.",
        "acts": [
            {
                "label": "Act 1 — The crypt",
                "arc": "Joker and Penguin break out of Arkham over a buried treasure; the chase leaves the Penguin bleeding on the wrong corpse, and Dracula wakes in Gotham City Cemetery. The disappearances begin — the media dubs the victims the 'Lost Ones,' and eyewitnesses describe a bat-like figure: Batman takes the blame.",
            },
            {
                "label": "Act 2 — Alucard",
                "arc": "Dracula moves through Bruce Wayne's world as 'Dr. Alucard,' a cultural anthropologist courting Vicki Vale's coverage. Batman cures the enslaved Joker with an antidote derived from his infected cells, learns from Alfred's research that the vampire's lost bride Carmilla was killed by sunlight — and loses Vicki to the catacombs beneath the cemetery before he can act on either.",
            },
            {
                "label": "Act 3 — The cure and the sun",
                "arc": "Batman mass-produces the vaccine and clears the Lost Ones in the catacombs, then plays the endgame on home ground: Dracula is lured into the Batcave, where Alfred's vaccine proves powerless against a born vampire — but the cave's prototype solar-energy machine burns him to ash. The Penguin, freed of his hypnosis, finds the treasure and inherits the blame; Batman is cleared; Vicki gets her story.",
            },
        ],
        "continuity": "Stands in The Batman's own continuity, not the DCAU — the year-three Batman, his rogues and his Gotham, crossed with Bram Stoker's Dracula as a loose homage to DC's Red Rain Elseworlds graphic novels. It was released on DVD as a companion piece to the theatrical summer of Batman Begins.",
        "legacy": "Widely held to be the best of The Batman's features — the series' sleek design language survives the genre transplant, and the horror register gives the young Batman his hardest test. A cult fixture of Halloween-season viewing for the generation raised on the show.",
    },
})

data['films'].append({
    "id": "brainiac",
    "title": "Superman: Brainiac Attacks",
    "year": 2006,
    "show": "stas",
    "format": "Direct-to-video film · 77 min",
    "sortOrder": 6,
    "source": "https://en.wikipedia.org/wiki/Superman:_Brainiac_Attacks",
    "logline": "Brainiac falls to Earth, Lex Luthor hires his own apocalypse, and the only cure for Lois Lane is a mineral that exists in one place: the Phantom Zone.",
    "premise": "Brainiac crash-lands on a meteor, hijacks LexCorp's weapon systems, and is apparently destroyed by Superman — until Luthor secretly rebuilds the machine intelligence with Kryptonite and a deal: kill Superman, and Luthor plays the hero who chased Earth's invader away. The plan works exactly until each party decides to betray the other. In between, a Kryptonite-ray poison puts Lois Lane in a hospital bed, and the only cure — Argonium 44 — exists solely in the Phantom Zone, a dimension of phantoms and illusions that traps Superman while Metropolis burns. The film's quiet spine is Clark's stalled confession: he nearly tells Lois the truth three times, and the ending — his tears carrying the cure — is the DCAU's strangest, sappiest save.",
    "cast": [
        {"slug": "superman", "name": "Superman", "role": "lead",
         "note": "Fighting poison, phantoms and his own secret — the cure literally rides on his feelings"},
        {"slug": "brainiac", "name": "Brainiac", "role": "lead",
         "note": "Rebuilt bigger; betrays Luthor the moment the contract allows"},
        {"slug": "lex-luthor", "name": "Lex Luthor", "role": "lead",
         "note": "Funds his own invasion to star in the rescue — and faces prosecution anyway"},
        {"slug": "lois-lane", "name": "Lois Lane", "role": "lead",
         "note": "The poison's patient zero; out of her hospital bed and racing to a story before the credits"},
        {"slug": "jimmy-olsen", "name": "Jimmy Olsen", "role": "support",
         "note": "The investigation's other hero — on Luthor's tail, and through Mercy in a stolen exoskeleton"},
        {"slug": "mercy-graves", "name": "Mercy Graves", "role": "oneshot",
         "note": "Luthor's enforcer; fights Jimmy to a standstill and a destroyed camera"},
        {"slug": "perry-white", "name": "Perry White", "role": "oneshot",
         "note": "The Planet's editor; his staffing shortage engineers the film's one almost-confession"},
    ],
    "bible": {
        "directors": "Curt Geda",
        "writers": "Duane Capizzi · story by Christopher Simmons & Duane Capizzi",
        "music": "Thomas Chase Jones",
        "runtime": "77 minutes",
        "released": "June 17, 2006 (TV) · June 20, 2006 (DVD)",
        "world": "Superman: The Animated Series' Metropolis, running slightly askew: the same Daily Planet newsroom and LexCorp skyline, but a Brainiac rebuilt around a weapons satellite and a Fortress of Solitude that can self-destruct on command. The Phantom Zone sequence — a red-lit dimension of drifting phantoms and manufactured illusions — is the film's one genuinely alien space.",
        "tone": "Saturday-morning scale with a soap-opera heart. The action beats are big and blunt — satellite lasers, exoskeleton brawls — while the emotional plot is a near-miss romance: Clark rehearsing the words, and the film finding increasingly baroque reasons he can't say them. The tonal whiplash is the film's signature, for better and worse.",
        "themes": [
            "The poison of secrets kept too long",
            "Villains contracting villains",
            "A cure that costs a confession",
            "The newsroom as home",
        ],
        "ensemble": "A four-hander with a bullpen: Superman and Brainiac as the scale of the conflict, Luthor as its author and its punchline, Lois as its heart. Jimmy Olsen gets an uncharacteristic action subplot — investigating Luthor and brawling Mercy in a hijacked exoskeleton — and Perry White's staffing decision quietly engineers the film's one almost-confession at a restaurant review.",
        "acts": [
            {
                "label": "Act 1 — The deal",
                "arc": "Brainiac lands, raids LexCorp data and is apparently destroyed; Luthor secretly recovers the core chip and rebuilds him — a partnership to kill Superman and crown Luthor as Earth's savior, sealed with Kryptonite and a hidden self-destruct module that Brainiac quietly removes.",
            },
            {
                "label": "Act 2 — The poison and the Zone",
                "arc": "Brainiac's Kryptonite rays put Lois in the hospital with a metallic poison; the Fortress's analysis names the only cure — Argonium 44, found solely in the Phantom Zone. Superman goes in after it, Brainiac follows and traps him in a dimension of phantom illusions, then returns to Metropolis to collect his side of the bargain.",
            },
            {
                "label": "Act 3 — The tears",
                "arc": "Superman fights out of the Zone with the cure, and the final Metropolis battle breaks the deal — Brainiac moves to kill Luthor and take the planet, and Luthor is injured in the crossfire and exposed. The cure is smashed in a hospital raid; Superman's goodbye embrace — his Kryptonian tears carrying the Argonium — saves Lois, who nearly works out his identity and is gently talked out of it. Clark un-quits the Planet to stay near her.",
            },
        ],
        "continuity": "Uses the Superman: The Animated Series designs and roster of characters but stands apart from DCAU canon — a standalone adventure produced as a marketing tie-in with 2006's live-action Superman Returns. The Brainiac here is a louder, straighter model than the STAS original, which is the tell that this Metropolis runs on a parallel track.",
        "legacy": "Commonly ranked the weakest of the DCAU-adjacent features — a tie-in in both timing and temperament — but preserved by fans for two things: the Phantom Zone detour, and an ending so earnestly strange that tears deliver the vaccine, it loops back around to charming.",
    },
})

# extend the file's _comment (append — existing sentences stay true)
data['_comment'] = (
    data['_comment'].rstrip()
    + " The six DCAU/universe films each carry a researched story bible (bible object: "
    "directors, writers, music, runtime, released + world, tone, themes, ensemble, acts, "
    "continuity, legacy); production facts verified against the films' Wikipedia records; "
    "beyond motp/subzero (wiki aggregate integrations), the four added films (rotj, motb, "
    "bvd, brainiac) are researched additions — their casts join films.json from the existing "
    "vault roster, every slug verified; slug:null rows (Jordan Pryce) are display-only."
)

with open(PATH, 'w') as f:
    json.dump(data, f, indent=2, ensure_ascii=False)
    f.write('\n')

print('films.json written:',
      len(data['films']), 'films —',
      ', '.join(f"{f_['id']}({'bible' if 'bible' in f_ else 'NO-BIBLE'})" for f_ in data['films']))
print('cast totals:', {f_['id']: len(f_['cast']) for f_ in data['films']})
