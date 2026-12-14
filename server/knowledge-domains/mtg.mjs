/**
 * Magic: The Gathering domain registration for Steve's generic Domain Knowledge system.
 * Registers ONLY the empty organizational structure (buckets & topics); Steve acquires
 * actual principles through gameplay, coaching, and sleep consolidation.
 */
import { registerDomain } from '../knowledge.mjs';

export const MTG_DOMAIN = {
  id: 'mtg',
  label: 'Magic: The Gathering',
  buckets: [
    {
      id: 'fundamentals',
      label: 'Fundamentals',
      topics: [
        { id: 'tempo', label: 'Tempo' },
        { id: 'damage_efficiency', label: 'Damage efficiency' },
        { id: 'card_advantage', label: 'Card advantage' },
        { id: 'mana_curve', label: 'Mana & curve' },
        { id: 'sequencing', label: 'Sequencing' },
        { id: 'win_conditions', label: 'Win conditions' },
      ],
    },
    {
      id: 'aggro',
      label: 'Aggro',
      topics: [
        { id: 'threat_preservation', label: 'Threat preservation' },
        { id: 'opening_hand', label: 'Opening hand evaluation' },
        { id: 'reach', label: 'Reach' },
        { id: 'resource_commitment', label: 'Resource commitment' },
        { id: 'racing', label: 'Racing' },
      ],
    },
    {
      id: 'midrange',
      label: 'Midrange',
      topics: [
        { id: 'role_assessment', label: 'Role assessment' },
        { id: 'threat_answer_balance', label: 'Threat vs answer balance' },
        { id: 'value_trades', label: 'Value trades' },
        { id: 'curve_top_end', label: 'Curve & top-end' },
        { id: 'stabilizing', label: 'Stabilizing' },
      ],
    },
    {
      id: 'combo',
      label: 'Combo',
      topics: [
        { id: 'combo_requirements', label: 'Combo requirements' },
        { id: 'combo_protection', label: 'Combo protection' },
        { id: 'combo_sequencing', label: 'Combo sequencing' },
      ],
    },
    {
      id: 'control',
      label: 'Control',
      topics: [
        { id: 'resource_conservation', label: 'Resource conservation' },
        { id: 'board_control', label: 'Board control' },
        { id: 'card_selection', label: 'Card selection' },
        { id: 'win_con_protection', label: 'Win condition protection' },
        { id: 'threat_prioritization', label: 'Threat prioritization' },
      ],
    },
  ],
};

export function ensureMtgDomain({ db } = {}) {
  return registerDomain(MTG_DOMAIN, db ? { db } : {});
}
