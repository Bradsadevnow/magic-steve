# Modern Metagame Seeding Manifest

Seeded 2026-12-17 from published tournament results on MTGTop8, validated against the local Scryfall-derived catalog (modern legality) and installed XMage Mage.Sets printings. The first 30 come from December 3–16, 2026. The second 20 (same day, for environment 24's archetype balance) fill the thin archetypes from May 2025 – December 2026 results, newest first, taking the best-placed list per archetype whose every card XMage can play. They were seeded with `node tools/seed-modern-decks.mjs notes/modern-seed-2026-12-17.json --write` after snapshot `2026-12-17T17-31-05-732Z-before-seeding-20-modern-decks`. The tool checks each card with `checkDraft` (catalog, Modern legality, XMage), and skips a name or an mtgtop8 deck already seeded. Archetypes follow what the list plays, not mtgtop8's bucket: its "Temur Aggro" list is a Cutter tempo deck, and "UR Control" is Izzet Tempo. Themes per deck are in `DECK_THEMES` in [archetypes.mjs](../server/magic/archetypes.mjs).

## Strategic Distribution

- **Aggro**: 10 (7 + 3)
- **Tempo**: 8 (3 + 5)
- **Midrange**: 8 (4 + 4)
- **Control**: 8 (5 + 3)
- **Ramp**: 5 (2 + 3)
- **Combo**: 10 (8 + 2)
- **Toolbox**: 1 (plays as Midrange)

Ramp stays thinnest: every recent Amulet Titan list plays Genesis Device and Roiling Canopy, which XMage doesn't have, and Broodscale and Gruul Utopia lists play Basking Broodscale or Malevolent Rumble, which the catalog lists as not Modern-legal.

## Seeded Archetypes (30)

| # | Archetype | Strategy | Main / SB | Pilot | Event | Date | Place | Source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Boros Energy | Aggro | 60 / 15 | rastaf | MTGO Challenge 32 | 16/12/26 | 9 | [MTGTop8](https://www.mtgtop8.com/event?e=95540&d=924741&f=MO) |
| 2 | Izzet Prowess | Tempo | 60 / 15 | jessy_samek | MTGO Challenge 32 | 16/12/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=95540&d=924742&f=MO) |
| 3 | Red Deck Wins / Burn | Aggro | 60 / 15 | quinniac | MTGO Challenge 32 | 16/12/26 | 2 | [MTGTop8](https://www.mtgtop8.com/event?e=95540&d=924748&f=MO) |
| 4 | Affinity | Aggro | 60 / 15 | Tinker147 | MTGO Challenge 32 | 16/12/26 | 15 | [MTGTop8](https://www.mtgtop8.com/event?e=95540&d=924755&f=MO) |
| 5 | Hardened Scales | Aggro | 60 / 15 | Casey Jacklyn | Cascadia TCG & Chronos Spectacular | 06/12/26 | 3-4 | [MTGTop8](https://www.mtgtop8.com/event?e=95047&d=921371&f=MO) |
| 6 | Merfolk | Tempo | 60 / 15 | Nicola Zannini | Winter Edition | 13/12/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=95464&d=924237&f=MO) |
| 7 | Eldrazi Aggro | Aggro | 60 / 15 | Truneck | MTGO League | 11/12/26 | 4 | [MTGTop8](https://www.mtgtop8.com/event?e=95220&d=922450&f=MO) |
| 8 | Domain Zoo | Aggro | 61 / 15 | bomberboss | MTGO Challenge 32 | 16/12/26 | 12 | [MTGTop8](https://www.mtgtop8.com/event?e=95540&d=924747&f=MO) |
| 9 | Jeskai Energy / Aggro | Tempo | 60 / 15 | Javier Castello | 14� Liga Lleida - J10 Dic | 12/12/26 | 3-4 | [MTGTop8](https://www.mtgtop8.com/event?e=95275&d=922833&f=MO) |
| 10 | Infect | Aggro | 60 / 15 | Enzo Demaretz | Qualifier CDF | 03/12/26 | 1 | [MTGTop8](https://www.mtgtop8.com/event?e=94795&d=919437&f=MO) |
| 11 | Orzhov / Esper Blink | Midrange | 60 / 15 | Giovane_Lupo | MTGO Challenge 16 | 15/12/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=95481&d=924332&f=MO) |
| 12 | Mono-Black Midrange | Midrange | 60 / 15 | Selfeisek | MTGO Challenge 32 | 13/12/26 | 10 | [MTGTop8](https://www.mtgtop8.com/event?e=95373&d=923573&f=MO) |
| 13 | Boros Ponza | Midrange | 60 / 15 | LucasG1ggs | MTGO Challenge 32 | 14/12/26 | 16 | [MTGTop8](https://www.mtgtop8.com/event?e=95426&d=923939&f=MO) |
| 14 | Simic Birthing Ritual | Midrange | 60 / 15 | Musick | Sunday Night Event - Aledark99 | 06/12/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=95030&d=921280&f=MO) |
| 15 | Dimir Frog Control | Control | 61 / 15 | ejk | MTGO Challenge 32 | 15/12/26 | 15 | [MTGTop8](https://www.mtgtop8.com/event?e=95527&d=924632&f=MO) |
| 16 | Azorius Control | Control | 60 / 15 | nahuel10 | MTGO Challenge 32 | 16/12/26 | 3-4 | [MTGTop8](https://www.mtgtop8.com/event?e=95540&d=924746&f=MO) |
| 17 | Esper Control | Control | 61 / 15 | albert62 | MTGO Challenge 32 | 13/12/26 | 11 | [MTGTop8](https://www.mtgtop8.com/event?e=95465&d=924240&f=MO) |
| 18 | Izzet Control | Control | 60 / 15 | Trapmaker | Saturday Shambles - Forgotten_woods | 12/12/26 | 2 | [MTGTop8](https://www.mtgtop8.com/event?e=95370&d=923550&f=MO) |
| 19 | Bant Control | Control | 60 / 15 | Polarbear | FNM Shambles - Forgotten_woods | 11/12/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=95272&d=922806&f=MO) |
| 20 | Urza Tron | Ramp | 60 / 15 | leandru | MTGO Challenge 32 | 16/12/26 | 14 | [MTGTop8](https://www.mtgtop8.com/event?e=95540&d=924744&f=MO) |
| 21 | Eldrazi Ramp | Ramp | 60 / 15 | Sarkhanvol | Saturday Shambles - Forgotten_woods | 12/12/26 | 3-4 | [MTGTop8](https://www.mtgtop8.com/event?e=95370&d=923552&f=MO) |
| 22 | Living End | Combo | 60 / 15 | Wilberto Molina | SAF 5ML Event | 13/12/26 | 2 | [MTGTop8](https://www.mtgtop8.com/event?e=95387&d=923698&f=MO) |
| 23 | Goryo's Vengeance | Combo | 60 / 15 | peter780108 | MTGO Challenge 32 | 16/12/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=95540&d=924745&f=MO) |
| 24 | Grixis Reanimator | Combo | 60 / 15 | bubblywubblytubbler | MTGO Challenge 32 | 14/12/26 | 10 | [MTGTop8](https://www.mtgtop8.com/event?e=95426&d=923951&f=MO) |
| 25 | Yawgmoth / Creatures Toolbox | Toolbox | 60 / 15 | Erleb666 | Sunday Night - Aledark99 | 13/12/26 | 3-4 | [MTGTop8](https://www.mtgtop8.com/event?e=95372&d=923567&f=MO) |
| 26 | Belcher | Combo | 60 / 15 | E90_DeliveryBoy | MTGO League | 13/12/26 | 5 | [MTGTop8](https://www.mtgtop8.com/event?e=95371&d=923561&f=MO) |
| 27 | Dimir Mill | Combo | 60 / 15 | Thiago Souza | LCQ #1 (2 Vagas CLM17) | 12/12/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=95351&d=923369&f=MO) |
| 28 | Indomitable Creativity | Combo | 60 / 15 | WhiteNinja | MTGO Challenge 16 | 12/12/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=95274&d=922830&f=MO) |
| 29 | Cosmogoyf Combo | Combo | 60 / 15 | hellisreal | MTGO Challenge 32 | 10/12/26 | 1 | [MTGTop8](https://www.mtgtop8.com/event?e=95199&d=922355&f=MO) |
| 30 | Phantom Menace (Mono White Control) | Combo | 60 / 15 | Ram Inigo | FNM | 11/12/26 | 5 | [MTGTop8](https://www.mtgtop8.com/event?e=95369&d=923545&f=MO) |

## Seeded Archetypes, second batch (20)

| # | Archetype | Strategy | Main / SB | Pilot | Event | Date | Place | Source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 31 | Death's Shadow | Tempo | 60 / 15 | Nagata Masaya | The Last Sun 2026 Qualifier | 15/08/26 | 1 | [MTGTop8](https://www.mtgtop8.com/event?e=89759&d=881209&f=MO) |
| 32 | Izzet Phoenix | Tempo | 60 / 15 | Richie Ong | RCQ | 02/08/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=89120&d=876356&f=MO) |
| 33 | Izzet Tempo | Tempo | 60 / 15 | Alico | MTGO Challenge 96 | 12/08/26 | 3-4 | [MTGTop8](https://www.mtgtop8.com/event?e=89524&d=879450&f=MO) |
| 34 | Jund | Midrange | 60 / 15 | Komiya Yoshihisa | The Last Sun 2026 Qualifier | 16/08/26 | 1 | [MTGTop8](https://www.mtgtop8.com/event?e=89788&d=881409&f=MO) |
| 35 | Orzhov Midrange | Midrange | 60 / 15 | Bunbuneru | MTGO Challenge 32 | 17/10/26 | 3-4 | [MTGTop8](https://www.mtgtop8.com/event?e=92482&d=902526&f=MO) |
| 36 | Mardu Energy | Midrange | 60 / 15 | Kenichi Natori | The Last Sun 2026 Qualifier | 08/08/26 | 1 | [MTGTop8](https://www.mtgtop8.com/event?e=89346&d=878029&f=MO) |
| 37 | Jeskai Control | Control | 60 / 15 | r0cknati0n | MTGO Challenge 32 | 14/11/26 | 1 | [MTGTop8](https://www.mtgtop8.com/event?e=93858&d=912716&f=MO) |
| 38 | Lantern Control | Control | 60 / 15 | Taddy_99 | MTGO Challenge 32 | 15/08/26 | 1 | [MTGTop8](https://www.mtgtop8.com/event?e=89773&d=881325&f=MO) |
| 39 | Hammer Time | Aggro | 60 / 15 | hyoooga | MTGO Challenge 16 | 13/10/26 | 2 | [MTGTop8](https://www.mtgtop8.com/event?e=92206&d=900459&f=MO) |
| 40 | Boros Hollow One | Aggro | 60 / 15 | Andrew Snucins | RCQ - F2FTour | 24/10/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=93026&d=906693&f=MO) |
| 41 | Mono-Red Kuldotha | Aggro | 60 / 15 | Jayden Bott | RCQ - F2FTour | 24/10/26 | 2 | [MTGTop8](https://www.mtgtop8.com/event?e=93026&d=906690&f=MO) |
| 42 | Dredge | Combo | 60 / 15 | Mathieu Krepiki | Qualifier CDF | 18/10/26 | 2 | [MTGTop8](https://www.mtgtop8.com/event?e=92635&d=903670&f=MO) |
| 43 | Valakut Titan | Ramp | 60 / 15 | apriolo1 | MTGO League | 09/07/26 | 1 | [MTGTop8](https://www.mtgtop8.com/event?e=87955&d=867333&f=MO) |
| 44 | Scapeshift | Ramp | 60 / 15 | Shimamura Kazushige | Champions Cup Store Qualifier | 20/07/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=88568&d=872238&f=MO) |
| 45 | Gruul Utopia | Ramp | 60 / 15 | Georgeb | ReCQ | 17/05/25 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=69003&d=722564&f=MO) |
| 46 | Bant Spirits | Tempo | 60 / 15 | Marc Anthony Casabona | RCQ | 16/05/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=85149&d=846760&f=MO) |
| 47 | Golgari Sacrifice | Midrange | 60 / 15 | ajifly | MTGO Challenge 64 | 11/09/26 | 11 | [MTGTop8](https://www.mtgtop8.com/event?e=90725&d=888827&f=MO) |
| 48 | Grixis Control | Control | 60 / 15 | Erik Kaplar | Nationals Aftermath Dual Edition | 22/11/26 | 5-8 | [MTGTop8](https://www.mtgtop8.com/event?e=94373&d=916368&f=MO) |
| 49 | Song of Creation | Combo | 60 / 15 | GinkoHS | MTGO Challenge 64 | 05/09/26 | 15 | [MTGTop8](https://www.mtgtop8.com/event?e=90547&d=887298&f=MO) |
| 50 | Temur Tempo | Tempo | 60 / 15 | Matthew | 2k 2-Slot RCQ - Land, Go Events | 30/08/26 | 3-4 | [MTGTop8](https://www.mtgtop8.com/event?e=90332&d=885713&f=MO) |

Second-batch exclusions: Amulet Titan (Genesis Device, Roiling Canopy in all 20 recent lists), Ruby Storm (Twinned Vision), Rakdos Delirium (Dark Matter Manipulator, Troll of Khazad-dûm), Golgari Darklight (Darklight Phoenix), Broodscale (Basking Broodscale and Malevolent Rumble not Modern-legal in the catalog), Shifting Woodland (Deep Space 9, Malevolent Rumble), Cascade Crash (the posted list has 79 main-deck cards), Mono-Black Eldrazi (the same list as Mono-Black Midrange above). Faeries, Tooth and Nail and Simic Field of the Dead had no list since 2025.

## Excluded Candidates (Engine / Legality)

| Archetype | Strategy | Exclusion Reason |
| --- | --- | --- |
| Rakdos Prowess | Aggro | Dark Matter Manipulator is unavailable for Modern.; Troll of Khazad-dûm is unavailable for Modern.; No XMage printing: Dark Matter Manipulator; No XMage printing: Troll of Khazad-dûm |
| Hollow One | Aggro | Troll of Khazad-dûm is unavailable for Modern.; No XMage printing: Troll of Khazad-dûm |
| Golgari Midrange | Midrange | Salt Vampire is unavailable for Modern.; Salt Vampire (SB) is unavailable for Modern.; No XMage printing: Salt Vampire; No XMage printing: Salt Vampire |
| Cascade Crash | Tempo | Lórien Revealed is unavailable for Modern.; No XMage printing: Lórien Revealed |
| Grixis Control | Control | Theorist's Sanctum is unavailable for Modern.; No XMage printing: Theorist's Sanctum |
| Lantern Control | Control | Karn, Argent Defender is unavailable for Modern.; No XMage printing: Karn, Argent Defender |
| Mono-Black Control | Control | Salt Vampire is unavailable for Modern.; No XMage printing: Salt Vampire |
| Valakut / TitanShift | Ramp | Genesis Device is unavailable for Modern.; Hexhaven Invigorator is unavailable for Modern.; Roiling Canopy is unavailable for Modern.; Test of Courage (SB) is unavailable for Modern.; No XMage printing: Genesis Device; No XMage printing: Hexhaven Invigorator; No XMage printing: Roiling Canopy; No XMage printing: Test of Courage |
| Ruby Storm | Combo | Twinned Vision is unavailable for Modern.; No XMage printing: Twinned Vision |
| Amulet Titan | Combo | Genesis Device is unavailable for Modern.; Roiling Canopy is unavailable for Modern.; No XMage printing: Genesis Device; No XMage printing: Roiling Canopy |
| Allosaurus / Neoform Combo | Combo | Test of Courage is unavailable for Modern.; No XMage printing: Test of Courage |
| Urza Thopter / Artifacts | Toolbox | Solitary Cell is unavailable for Modern.; No XMage printing: Solitary Cell |

## XMage sample decks (2026-12-23)

`node tools/import-xmage-decks.mjs [folder] --labels tools/xmage-deck-labels.json [--write]` brings XMage's shipped `.dck` files (default: mage-bench's `sample-decks/Modern`) into the Workshop. Each deck goes through `checkDraft` like the MTGTop8 seeds. A deck sharing 70% or more of its cards (copies counted, over the larger list) with a Modern deck already in the Workshop is a duplicate and skipped; a file imported before is skipped too. Names are cleaned from the file name ("Death-S-Shadow" → "Death's Shadow") unless the labels file gives one, and every deck written needs an archetype in the labels file: the label follows what the list plays, not the file name. Imported decks carry `labels` and `source: { kind: "xmage_sample", file, folder }`, so the batch can be found and removed; `--write` copies the database to `data/backups/` first.

XMage's Modern folder (updated 2026-11-29) gave four decks on the first pass. Of its 30 files, 5 are duplicates (Eldrazi, Goryo's Vengeance, Izzet Prowess, Mill, Temur Prowess) and 21 are not playable as shipped: 15 have short main decks (37–59 cards, cards missing from XMage's own files) and the rest play Malevolent Rumble, Basking Broodscale or Phlage, which the catalog lists as not legal in Modern. The four, with labels chosen from the lists:

| File | Name | Colors | Label |
| --- | --- | --- | --- |
| Death-S-Shadow | Grixis Death's Shadow | UBR | tempo · graveyard |
| Grixis-Midrange | Dimir Wan Shi Tong Control | UB | control · spells |
| Hammer-Time | Boros Cori-Steel Hammer | WR | aggro · artifacts |
| Rakdos-Midrange | Rakdos Hollow One | BR | aggro · graveyard, discard |

**Classics (second batch, same day; Brad: "a lot of those older standard decks were fun AF").** The year folders, Decks to Beat, Top8 PT and Worlds, and Standard hold about 1,050 files; walked with subfolders, 475 were legal in Modern and not duplicates, most of them beginner precons (Starter Decks, Intro Packs, Event Decks) or month-to-month copies of the same list. `tools/xmage-deck-labels-classics.json` picks 39 from Decks to Beat and the Pro Tour / Worlds Top 8s, one list per deck family, named by deck and year with pilots left out ("Faeries (2008)", "Caw-Blade (2011)", "Owling Mine (2006)"): 12 aggro, 8 midrange, 7 control, 5 ramp, 4 tempo, 3 combo. A legal deck with no entry in the labels file reads "not picked" and is never written. Run it with the two folders as arguments:

`node tools/import-xmage-decks.mjs "<sample-decks>/Decks to Beat" "<sample-decks>/Top8 PT and Worlds decks (Standard)" --labels tools/xmage-deck-labels-classics.json`

Modern deck colors (2026-12-23) are the colored pips the deck's spells cost (`deckColors` in [workshop.mjs](../server/magic/workshop.mjs)), not color identity: lands add nothing, a Phyrexian pip adds nothing, and a hybrid pip adds its colors only when the deck plays neither. A {C} pip (colorless mana only Eldrazi Temple, Wastes and the like make) counts as colorless, shown first: Eldrazi Aggro reads ◇ with red and green splashes.
