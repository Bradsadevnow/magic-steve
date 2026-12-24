import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedger, planningContract, renderPlanning, applyOps } from '../server/magic/plans.mjs';
import { renderDecision, validateReply } from '../server/magic/decide.mjs';
import { blockError } from '../server/magic/block-assignment.mjs';

test('planning lists actual available parents and preserves missing-parent rejection', () => {
  const ledger = createLedger({ commander: true });
  let prompt = renderPlanning({ ledger, turn: 1, boardText: 'Steve life 20' });
  assert.match(prompt, /strategies \[none\]/);
  const r = applyOps(ledger, [{op:'establish',type:'strategy',id:'winroute',for:'goal1',text:'Build Valakut damage'}], {turn:1,planning:1});
  assert.equal(r.rejected.length,0);
  prompt = planningContract(r.ledger).join('\n');
  assert.match(prompt, /strategies \[strategy1\]/);
  assert.match(prompt, /condition still false now/);
  assert.match(prompt, /Assumptions must hold now/);
  assert.match(prompt, /cast criteria only on tasks/);
  const bad = applyOps(r.ledger,[{op:'establish',type:'task',for:'none',text:'Pass',criteria:[]}],{turn:1,planning:2});
  assert.equal(bad.rejected.length,1);
});
test('visible hand IDs stay illegal when the engine offers other actions', () => {
  const p={action_pending:true,action_type:'GAME_SELECT',response_type:'select',message:'Play spells and abilities',context:'T3 Precombat Main (Steve) YOUR_MAIN',
    board:[{name:'Steve',is_you:true,life:10,hand:[{id:'p11',name:'Erode'}],battlefield:[]},{name:'Mage',life:20,battlefield:[]}],
    choices:[{id:'p16',name:'Mountain',action:'play_land'}]};
  assert.match(renderDecision(p), /Hand and battlefield IDs identify visible objects/);
  assert.equal(validateReply({choice:'p11',why:'Cast Erode'},p).ok,false);
});
const blocks={action_pending:true,action_type:'GAME_DECLARE_BLOCKERS',response_type:'select',message:'Declare blockers',context:'T4 Declare Blockers (Mage)',
  choices:[{id:'p1',name:'Bear',choice_type:'blocker'},{id:'p2',name:'Bear',choice_type:'blocker'}],
  incoming_attackers:[{id:'p8',name:'Attacker'},{id:'p9',name:'Another attacker'}],board:[]};
test('duplicate blockers are rejected with both conflicting assignments', () => {
  const error=blockError(blocks,['p1:p8','p1:p9']);
  assert.match(error,/p1 is repeated in p1:p8, p1:p9/);
  assert.equal(blockError(blocks,['p1:p8','p2:p8']),null);
  assert.match(renderDecision(blocks),/Assign each blocker ID once at most/);
});
test('menace and flying restrictions still reject illegal blocks', () => {
  const menace={...blocks,incoming_attackers:[{id:'p8',name:'Menace creature',rules:['Menace']}]};
  assert.match(blockError(menace,['p1:p8']),/menace/);
  assert.equal(blockError(menace,['p1:p8','p2:p8']),null);
  const flying={...blocks,incoming_attackers:[{id:'p8',name:'Flier',rules:['Flying']}]};
  assert.match(blockError(flying,['p1:p8']),/flying/);
});
