import test from 'node:test';
import assert from 'node:assert/strict';
import { fixedTargetDamage, pendingDamageLines } from '../server/magic/pending-damage.mjs';
import { renderDecision } from '../server/magic/decide.mjs';

const ability = (target = null, owner = 'Steve') => ({owner,name:'Valakut, the Molten Pinnacle',source_card:'Valakut, the Molten Pinnacle',
  ability_text:'Whenever a Mountain you control enters, if you control at least five other Mountains, you may have Valakut, the Molten Pinnacle deal 3 damage to any target.',
  ...(target ? {targets:[{id:target,name:target}]} : {})});
const position = stack => ({action_pending:true,action_type:'GAME_SELECT',response_type:'select',message:'Select any target',context:'T8 Precombat Main (Steve) YOUR_MAIN',
  board:[{name:'Steve',is_you:true,life:12,battlefield:[],hand:[]},{name:'Mage',life:11,battlefield:[{id:'p94',name:'Phyrexian Goblin Token',power:'1',toughness:'1',card_types:['Creature']}]}],
  stack, choices:[{id:'p1',name:'Mage',target_type:'player'},{id:'p94',name:'Phyrexian Goblin Token',target_type:'permanent'}]});

test('recorded Valakut pattern exposes damage already aimed at the same token and player lethal arithmetic', () => {
  const current=ability(),p=position([current,...Array.from({length:8},()=>ability('p94'))]);
  const text=pendingDamageLines(p,current).join('\n');
  assert.match(text,/p94 Phyrexian Goblin Token: 24 damage already queued in 8 targeted abilities, reaching its 1 toughness without another hit/);
  assert.match(text,/Mage: 11 life, 0 damage already queued. 4 further hits of 3/);
  assert.match(text,/unresolved/);
  assert.match(text,/optional damage is accepted/);
  assert.match(renderDecision(p),/=== DAMAGE TARGETING ===/);
});

test('player math subtracts only explicit pending own fixed damage', () => {
  const current=ability(),p=position([current,ability('p1'),ability('p1'),ability('p94'),ability('p1','Mage')]);
  assert.match(pendingDamageLines(p,current).join('\n'),/11 life, 6 damage already queued. 2 further hits of 3/);
  assert.match(pendingDamageLines(position([current,...Array.from({length:4},()=>ability('p1'))]),current).join('\n'),/0 further hits/);
});

test('unknown damage, multi-target allocations and untargeted triggers are not counted', () => {
  const current=ability(),unknown={...ability('p1'),ability_text:'Deal X damage to any target.'};
  const divided={...ability('p1'),targets:[{id:'p1'},{id:'p94'}]};
  assert.match(pendingDamageLines(position([current,unknown,divided,ability()]),current).join('\n'),/11 life, 0 damage already queued/);
  assert.equal(fixedTargetDamage(unknown),null);
  assert.equal(fixedTargetDamage({ability_text:'Deal 3 damage divided as you choose among any number of targets.'}),null);
  assert.deepEqual(pendingDamageLines(position([]),unknown),[]);
  assert.deepEqual(pendingDamageLines(position([]),ability(null,'Mage')),[]);
});

test('different tokens stay separate and thresholds respect marked damage', () => {
  const current=ability(),p=position([current,ability('p94'),ability('p95')]);
  p.board[1].battlefield[0].toughness=5;
  let text=pendingDamageLines(p,current).join('\n');
  assert.doesNotMatch(text,/reaching its 5 toughness/);
  p.board[1].battlefield[0].marked_damage=2;
  text=pendingDamageLines(p,current).join('\n');
  assert.match(text,/3 damage already queued in 1 targeted abilities, reaching its 5 toughness/);
  assert.doesNotMatch(text,/p95/);
});

test('life arithmetic remains separate for every offered opponent in a pod', () => {
  const current=ability(),p=position([current,ability('p1')]);
  p.board.push({name:'Third',life:20,battlefield:[]});
  p.choices.push({id:'p3',name:'Third',target_type:'player'});
  const text=pendingDamageLines(p,current).join('\n');
  assert.match(text,/Mage: 11 life, 3 damage already queued. 3 further hits/);
  assert.match(text,/Third: 20 life, 0 damage already queued. 7 further hits/);
});

test('adjacent identical targeted damage entries are counted without changing order', async () => {
  const { compactDamageStack } = await import('../server/magic/pending-damage.mjs');
  const render = item => item.name + ':' + (item.targets?.[0]?.id ?? 'unassigned');
  assert.deepEqual(compactDamageStack([ability(),ability('p94'),ability('p94'),ability('p1'),ability('p94')],render),
    ['Valakut, the Molten Pinnacle:unassigned','Valakut, the Molten Pinnacle:p94 [2 identical stack entries]','Valakut, the Molten Pinnacle:p1','Valakut, the Molten Pinnacle:p94']);
});
