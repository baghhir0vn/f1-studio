import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';

const qaDir=dirname(fileURLToPath(import.meta.url));
const root=join(qaDir,'../..');
const productionSha='605c76bd0640761e137369c42865360af1ae9372';

test('the exact Production artifact uses legacy direct UPDATE and current code uses the guarded RPC',async()=>{
  const legacyApi=execFileSync('git',['show',`${productionSha}:js/api.js`],{encoding:'utf8'});
  const legacyService=execFileSync('git',['show',`${productionSha}:js/services/order-service.js`],{encoding:'utf8'});
  const currentApi=await readFile(join(root,'js/api.js'),'utf8');
  const currentService=await readFile(join(root,'js/services/order-service.js'),'utf8');
const cutoverSql=await readFile(join(root,'supabase/cutover/phase1.sql'),'utf8');
const ciPrepare=await readFile(join(root,'qa/phase1/prepare-supabase-ci.mjs'),'utf8');

  assert.match(legacyApi,/orderService\.setStatus\(id,\s*body\.status\)/,
    'The pinned legacy API must contain the observed order-status handler.');
  assert.match(legacyService,/sb\.from\(['"]orders['"]\)\.update\(\{\s*status\s*\}\)/,
    'The pinned Production service must contain the observed direct orders UPDATE.');
  assert.match(currentApi,/orderService\.setStatus\(id,\s*body\.status\)/,
    'The current API route must still call the status service.');
  assert.match(currentService,/sb\.rpc\(['"]admin_set_order_status['"]/, 
    'The current service must route status changes through the guarded inventory-aware RPC.');
  assert.doesNotMatch(currentService,/sb\.from\(['"]orders['"]\)\.update\(\{\s*status\s*\}\)/,
    'The current artifact must not retain the legacy direct write path.');
  assert.match(cutoverSql,/create or replace function public\.admin_set_order_status\(/,
    'The guarded RPC must be created by the Phase 1 cutover.');
  assert.match(cutoverSql,/drop policy\s+"orders admin update"/i,
    'The legacy broad update path must be removed by cutover.');
  assert.match(cutoverSql,/ORDER_STATUS_IMPLEMENTATION_DRIFT/,
    'Cutover must fail closed if the live pre-cutover RPC implementation differs.');
  assert.match(ciPrepare,/legacyRpc/,
    'The isolated pre-cutover fixture must explicitly define the expected legacy RPC.');
});

