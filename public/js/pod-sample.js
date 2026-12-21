// Snapshot from the headless pod smoke, turn 5 combat damage, decision #6.
// Public battlefield and Steve's visible hand. The crowded layout fixture is synthetic.
const attack = {
  turn: 5,
  phase: "Combat",
  step: "Combat Damage",
  active_player: "Steve",
  priority_player: "Steve",
  combat: [{"blocked": false, "defending": "DemonMage", "attackers": [{"name": "Lathril, Blade of the Elves", "id": "p8", "power": "2", "toughness": "3"}]}],
  stack: [{"owner": "Steve", "ability_text": "Whenever Lathril, Blade of the Elves deals combat damage to a player, create that many 1/1 green Elf Warrior creature tokens.", "name": "Lathril, Blade of the Elves", "source_card": "Lathril, Blade of the Elves", "source_id": "p8", "targets": [{"name": "DemonMage", "id": "p1"}]}],
  board: [
    { name: "GolgariMage", life: 39, hand_size: 5, library_size: 84,
      battlefield: [
        {"tapped": true, "name": "Forest", "rules": ["{T}: Add {G}."], "id": "p18", "card_types": ["Land"]},
        {"tapped": true, "name": "Forest", "rules": ["{T}: Add {G}."], "id": "p40", "card_types": ["Land"]},
        {"tapped": false, "name": "Forest", "rules": ["{T}: Add {G}."], "id": "p80", "card_types": ["Land"]},
        {"tapped": true, "name": "Island", "rules": ["{T}: Add {U}."], "id": "p20", "card_types": ["Land"]},
        {"tapped": false, "name": "Island", "rules": ["{T}: Add {U}."], "id": "p63", "card_types": ["Land"]},
        {"tapped": false, "name": "Memory Erosion", "rules": ["Whenever an opponent casts a spell, that player mills two cards."], "id": "p44", "card_types": ["Enchantment"]},
        {"tapped": false, "name": "Oblivion Stone", "rules": ["{4}, {T}: Put a fate counter on target permanent.", "{5}, {T}, Sacrifice {this}: Destroy each nonland permanent without a fate counter on it, then remove all fate counters from all permanents."], "id": "p57", "card_types": ["Artifact"]},
        {"tapped": false, "name": "Simic Signet", "rules": ["{1}, {T}: Add {G}{U}."], "id": "p22", "card_types": ["Artifact"]},
      ],
      command_zone: [
        {"mana_cost": "{2}{B}{G}{U}", "name": "The Mimeoplasm", "rules": ["As {this} enters, you may exile two creature cards from graveyards. If you do, it enters as a copy of one of those cards with a number of additional +1/+1 counters on it equal to the power of the other card.", "Commander"], "power": "0", "id": "p6", "toughness": "0"},
      ],
      graveyard: [
        {"name": "Mulldrifter", "rules": ["Flying", "When {this} enters, draw two cards.", "Evoke {2}{U} (You may cast this spell for its evoke cost. If you do, it's sacrificed when it enters the battlefield.)"], "id": "p21"},
        {"name": "Tranquil Thicket", "rules": ["{this} enters tapped.", "{T}: Add {G}.", "Cycling {G} ({G}, Discard this card: Draw a card.)"], "id": "p51"},
      ],
    },
    { name: "DemonMage", life: 34, hand_size: 5, library_size: 83, commander_tax: 1,
      battlefield: [
        {"tapped": true, "name": "Arcane Lighthouse", "rules": ["{T}: Add {C}.", "{1}, {T}: Until end of turn, creatures your opponents control lose hexproof and shroud and can't have hexproof or shroud."], "id": "p65", "card_types": ["Land"]},
        {"tapped": false, "attachments": [{"name": "Swiftfoot Boots", "id": "p15"}], "name": "Demon Token", "rules": ["Flying", "Hexproof", "Haste"], "id": "p93", "card_types": ["Creature"], "power": "5", "toughness": "5", "summoning_sick": false, "token": true},
        {"tapped": false, "name": "Jet Medallion", "rules": ["Black spells you cast cost {1} less to cast."], "id": "p46", "card_types": ["Artifact"]},
        {"tapped": false, "counters": {"loyalty": 1}, "loyalty": 1, "name": "Ob Nixilis of the Black Oath", "rules": ["+2: Each opponent loses 1 life. You gain life equal to the life lost this way.", "-2: Create a 5/5 black Demon creature token with flying. You lose 2 life.", "-8: You get an emblem with \"{1}{B}, Sacrifice a creature: You gain X life and draw X cards, where X is the sacrificed creature's power.\"", "{this} can be your commander.", "Commander 1 time played from the command zone."], "id": "p5", "card_types": ["Planeswalker"]},
        {"tapped": true, "name": "Swamp", "rules": ["{T}: Add {B}."], "id": "p10", "card_types": ["Land"]},
        {"tapped": true, "name": "Swamp", "rules": ["{T}: Add {B}."], "id": "p11", "card_types": ["Land"]},
        {"tapped": true, "name": "Swamp", "rules": ["{T}: Add {B}."], "id": "p12", "card_types": ["Land"]},
        {"tapped": true, "name": "Swamp", "rules": ["{T}: Add {B}."], "id": "p53", "card_types": ["Land"]},
        {"tapped": false, "attached_to": "Demon Token", "name": "Swiftfoot Boots", "rules": ["Equipped creature has hexproof and haste.", "Equip {1} ({1}: Attach to target creature you control. Equip only as a sorcery.)"], "id": "p15", "card_types": ["Artifact"], "attached_to_id": "p93"},
      ],
      graveyard: [
        {"name": "Butcher of Malakir", "rules": ["Flying", "Whenever {this} or another creature you control dies, each opponent sacrifices a creature of their choice."], "id": "p58"},
        {"name": "Overseer of the Damned", "rules": ["Flying", "When {this} enters, you may destroy target creature.", "Whenever a nontoken creature an opponent controls dies, create a tapped 2/2 black Zombie creature token."], "id": "p90"},
        {"name": "Swamp", "rules": ["{T}: Add {B}."], "id": "p91"},
        {"name": "Tendrils of Corruption", "rules": ["{this} deals X damage to target creature and you gain X life, where X is the number of Swamps you control."], "id": "p59"},
      ],
    },
    { name: "JundMage", life: 41, hand_size: 4, library_size: 83,
      battlefield: [
        {"tapped": true, "name": "Forest", "rules": ["{T}: Add {G}."], "id": "p24", "card_types": ["Land"]},
        {"tapped": true, "name": "Goblin Sharpshooter", "rules": ["{this} doesn't untap during your untap step.", "Whenever a creature dies, untap {this}.", "{T}: {this} deals 1 damage to any target."], "id": "p25", "card_types": ["Creature"], "power": "1", "toughness": "1", "summoning_sick": false},
        {"tapped": true, "name": "Golgari Guildgate", "rules": ["{this} enters tapped.", "{T}: Add {B}.", "{T}: Add {G}."], "id": "p26", "card_types": ["Land"]},
        {"tapped": false, "name": "Kazandu Refuge", "rules": ["{this} enters tapped.", "When {this} enters, you gain 1 life.", "{T}: Add {R}.", "{T}: Add {G}."], "id": "p60", "card_types": ["Land"]},
        {"tapped": true, "counters": {"+1/+1": 1}, "name": "Llanowar Reborn", "rules": ["{this} enters tapped.", "{T}: Add {G}.", "Graft 1 (This land enters the battlefield with a +1/+1 counter on it. Whenever a creature enters the battlefield, you may move a +1/+1 counter from this land onto it.)"], "id": "p95", "card_types": ["Land"]},
        {"tapped": false, "name": "Obelisk of Jund", "rules": ["{T}: Add {B}.", "{T}: Add {R}.", "{T}: Add {G}."], "id": "p48", "card_types": ["Artifact"]},
        {"tapped": true, "name": "Rakdos Guildgate", "rules": ["{this} enters tapped.", "{T}: Add {B}.", "{T}: Add {R}."], "id": "p66", "card_types": ["Land"]},
      ],
      command_zone: [
        {"mana_cost": "{3}{B}{R}{G}", "name": "Prossh, Skyraider of Kher", "rules": ["When you cast this spell, create X 0/1 red Kobold creature tokens named Kobolds of Kher Keep, where X is the amount of mana spent to cast it.", "Flying", "Sacrifice another creature: {this} gets +1/+0 until end of turn.", "Commander"], "power": "5", "id": "p7", "toughness": "5"},
      ],
      graveyard: [
        {"name": "Grim Backwoods", "rules": ["{T}: Add {C}.", "{2}{B}{G}, {T}, Sacrifice a creature: Draw a card."], "id": "p73"},
        {"name": "Hooded Horror", "rules": ["{this} can't be blocked as long as defending player controls the most creatures or is tied for the most."], "id": "p74"},
        {"name": "Shattergang Brothers", "rules": ["{2}{B}, Sacrifice a creature: Each other player sacrifices a creature.", "{2}{R}, Sacrifice an artifact: Each other player sacrifices an artifact.", "{2}{G}, Sacrifice an enchantment: Each other player sacrifices an enchantment."], "id": "p98"},
        {"name": "Tempt with Vengeance", "rules": ["Tempting offer &mdash; Create X 1/1 red Elemental creature tokens with haste. Each opponent may create X 1/1 red Elemental creature tokens with haste. For each opponent who does, create X 1/1 red Elemental creature tokens with haste."], "id": "p99"},
        {"name": "Wight of Precinct Six", "rules": ["{this} gets +1/+1 for each creature card in your opponents' graveyards."], "id": "p29"},
      ],
    },
    { hand_size: 7, is_you: true, commander_tax: 1, name: "Steve", library_size: 83, life: 40,
      battlefield: [
        {"tapped": false, "name": "Forest", "rules": ["{T}: Add {G}."], "id": "p32", "card_types": ["Land"]},
        {"tapped": false, "name": "Forest", "rules": ["{T}: Add {G}."], "id": "p33", "card_types": ["Land"]},
        {"tapped": true, "name": "Lathril, Blade of the Elves", "rules": ["Menace", "Whenever {this} deals combat damage to a player, create that many 1/1 green Elf Warrior creature tokens.", "{T}, Tap ten untapped Elves you control: Each opponent loses 10 life and you gain 10 life.", "Commander 1 time played from the command zone.", "Commander did 2 combat damage to player DemonMage."], "id": "p8", "card_types": ["Creature"], "power": "2", "toughness": "3", "summoning_sick": false},
        {"tapped": false, "name": "Swamp", "rules": ["{T}: Add {B}."], "id": "p35", "card_types": ["Land"]},
        {"tapped": false, "name": "Swamp", "rules": ["{T}: Add {B}."], "id": "p36", "card_types": ["Land"]},
      ],
      hand: [
        {"mana_cost": "{2}{G}{G}", "name": "Beast Whisperer", "rules": ["Whenever you cast a creature spell, draw a card."], "power": "2", "id": "p30", "toughness": "3"},
        {"mana_cost": "{3}{G}", "name": "Elvish Promenade", "rules": ["Create a 1/1 green Elf Warrior creature token for each Elf you control.", ": ", "Elves you control: 1"], "id": "p75"},
        {"mana_cost": "{5}{G}{G}{G}", "name": "End-Raze Forerunners", "rules": ["Vigilance", "Trample", "Haste", "When {this} enters, other creatures you control get +2/+2 and gain vigilance and trample until end of turn."], "power": "7", "id": "p31", "toughness": "7"},
        {"name": "Forest", "is_land": true, "rules": ["{T}: Add {G}."], "id": "p43"},
        {"name": "Forest", "is_land": true, "rules": ["{T}: Add {G}."], "id": "p50"},
        {"name": "Foul Orchard", "is_land": true, "rules": ["{this} enters tapped.", "{T}: Add {B}.", "{T}: Add {G}."], "id": "p34"},
        {"name": "Swamp", "is_land": true, "rules": ["{T}: Add {B}."], "id": "p100"},
      ],
      graveyard: [
        {"name": "Prowess of the Fair", "rules": ["Whenever another nontoken Elf is put into your graveyard from the battlefield, you may create a 1/1 green Elf Warrior creature token."], "id": "p78"},
        {"name": "Putrefy", "rules": ["Destroy target artifact or creature. It can't be regenerated."], "id": "p62"},
        {"name": "Swamp", "rules": ["{T}: Add {B}."], "id": "p79"},
        {"name": "Sylvan Messenger", "rules": ["Trample", "When {this} enters, reveal the top four cards of your library. Put all Elf cards revealed this way into your hand and the rest on the bottom of your library in any order."], "id": "p71"},
        {"name": "Timberwatch Elf", "rules": ["{T}: Target creature gets +X/+X until end of turn, where X is the number of Elves on the battlefield."], "id": "p72"},
      ],
    },
  ],
};

const commanders = {
  Steve: 'Lathril, Blade of the Elves',
  GolgariMage: 'The Mimeoplasm',
  DemonMage: 'Ob Nixilis of the Black Oath',
  JundMage: 'Prossh, Skyraider of Kher',
};

function crowdedBoard() {
  const creature = (id, name, power, toughness, rules = []) => ({ id, name, power, toughness, rules, card_types: ['Creature'] });
  const permanent = (id, name, type, rules = []) => ({ id, name, rules, card_types: [type] });
  const copies = (prefix, count, make) => Array.from({ length: count }, (_, i) => make(`${prefix}-${i}`));
  const extras = [
    [creature('mulldrifter', 'Mulldrifter', 2, 2, ['Flying']), creature('fleshbag', 'Fleshbag Marauder', 3, 1),
      creature('vorinclex', 'Vorinclex, Voice of Hunger', 7, 6), creature('eternal', 'Eternal Witness', 2, 1),
      creature('acidic', 'Acidic Slime', 2, 2), creature('mortivore', 'Mortivore', 6, 6), creature('sakura', 'Sakura-Tribe Elder', 1, 1),
      permanent('propaganda', 'Propaganda', 'Enchantment'), permanent('signet', 'Golgari Signet', 'Artifact'),
      ...copies('g-land', 4, id => permanent(id, 'Forest', 'Land'))],
    [creature('reaver', 'Reiver Demon', 6, 6), creature('pestilence', 'Pestilence Demon', 7, 6, ['Flying']),
      creature('ghast', 'Crypt Ghast', 2, 2), creature('fleshcarver', 'Flesh Carver', 2, 2),
      permanent('arena', 'Phyrexian Arena', 'Enchantment'), permanent('wound', 'Wound Reflection', 'Enchantment'),
      ...copies('d-token', 8, id => creature(id, 'Demon Token', 5, 5, ['Flying'])),
      ...copies('d-land', 5, id => permanent(id, 'Swamp', 'Land'))],
    [creature('jade', 'Jade Mage', 2, 1), creature('skysweeper', 'Elvish Skysweeper', 1, 1),
      creature('titan', 'Inferno Titan', 6, 6), creature('ghave', 'Sprouting Thrinax', 3, 3),
      permanent('bombardment', 'Goblin Bombardment', 'Enchantment', ['Sacrifice a creature: Goblin Bombardment deals 1 damage to any target.']),
      { ...permanent('vow', 'Vow of Flight', 'Enchantment', ['Enchant creature', 'Enchanted creature gets +2/+2 and has flying.']),
        attached_to_id: 'mulldrifter' },
      ...copies('j-token', 8, id => creature(id, 'Kobolds of Kher Keep Token', 0, 1)),
      ...copies('j-land', 5, id => permanent(id, 'Mountain', 'Land'))],
    [creature('archdruid', 'Elvish Archdruid', 2, 2), creature('beast', 'Beast Whisperer', 2, 3),
      creature('riders', 'Wolverine Riders', 4, 4), creature('warmaster', 'Elvish Warmaster', 2, 2),
      permanent('ring', 'Sol Ring', 'Artifact'), ...copies('e-token', 12, id => creature(id, 'Elf Warrior Token', 1, 1)),
      ...copies('e-land', 8, id => permanent(id, 'Forest', 'Land'))],
  ];
  return {
    ...attack, turn: 12, step: 'Declare Attackers', priority_player: 'JundMage',
    board: attack.board.map((seat, index) => ({ ...seat, life: [19, 14, 25, 21][index],
      battlefield: [...seat.battlefield, ...extras[index]] })),
    stack: [
      { name: 'Goblin Bombardment', owner: 'JundMage', source_id: 'bombardment', ability_text: 'Goblin Bombardment deals 1 damage to any target.',
        targets: [{ name: 'Beast Whisperer', id: 'beast' }] },
      { name: 'Ob Nixilis of the Black Oath', owner: 'DemonMage', ability_text: 'Each opponent loses 1 life. You gain life equal to the life lost this way.' },
      { name: 'Inferno Titan', owner: 'JundMage', source_id: 'titan', ability_text: 'Inferno Titan deals 3 damage divided among one, two, or three targets.',
        targets: [{ name: 'Elvish Archdruid', id: 'archdruid' }, { name: 'DemonMage' }] },
    ],
  };
}

export function podSample(kind = 'pod') {
  const crowded = kind === 'pod-crowded';
  const seat_state = crowded ? crowdedBoard() : attack;
  return {
    podPreview: crowded ? 'crowded' : 'attack',
    replay: true,
    game: { id: kind, status: 'running', workshop: { podCommanders: commanders } },
    seat_state, seat_board: seat_state.board,
  };
}
