import test from 'node:test';
import assert from 'node:assert/strict';
import {SupervisorPolicy,responsiveHealth} from '../scripts/supervisor-policy.mjs';

test('only repeated unresponsive service triggers recovery, with capped retries',()=>{
 const p=new SupervisorPolicy();
 assert.equal(p.health(false,0),false);assert.equal(p.health(false,10000),false);
 assert.equal(p.health(true,20000),false);assert.equal(p.health(false,30000),false);
 assert.equal(p.health(false,40000),false);assert.equal(p.health(false,50000),true);
 assert.deepEqual(Array.from({length:8},()=>p.retryDelay()),[2000,4000,8000,16000,32000,60000,60000,60000]);
 p.health(true,0);p.health(true,120000);assert.equal(p.retryDelay(),2000);
});
test('healthy HTTP cannot conceal a round stuck beyond its deadline and cleanup allowance',()=>{
 const health={pid:42,roundAgeSeconds:0,roundDeadlineSeconds:240};
 assert.equal(responsiveHealth(health,42),true);
 assert.equal(responsiveHealth({...health,roundAgeSeconds:300},42),true);
 assert.equal(responsiveHealth({...health,roundAgeSeconds:301},42),false);
 assert.equal(responsiveHealth(health,99),false);
 assert.equal(responsiveHealth({},42),false);
});
