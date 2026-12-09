import assert from 'node:assert/strict';
import {copyFile,mkdir,readdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const qaDir=dirname(fileURLToPath(import.meta.url));
const root=resolve(qaDir,'../..');
const projectDir=join(qaDir,'local-supabase');
const migrationsDir=join(projectDir,'supabase','migrations');
await mkdir(migrationsDir,{recursive:true});
assert.deepEqual(await readdir(migrationsDir),[], 'Refusing to overwrite existing CI migrations.');

const cutover=await readFile(join(root,'supabase','cutover','phase1.sql'),'utf8');
const original=cutover.match(/\$original\$([\s\S]*?)\$original\$/);
assert.ok(original?.[1], 'The cutover guard must contain the expected legacy RPC implementation.');

const legacyRpc='create function public.admin_set_order_status(p_order_id bigint,p_status text) returns jsonb\n'+
  'language plpgsql security definer set search_path = \'\' as $legacy$\n'+original[1]+'\n$legacy$;\n';
await writeFile(join(migrationsDir,'20261208000001_legacy_status_rpc.sql'),legacyRpc,'utf8');
await copyFile(join(projectDir,'baseline.sql'),join(migrationsDir,'20261208000000_synthetic_app_schema.sql'));

const sourceMigrations=[
  ['20261208000100_staff_authority.sql','202612080001_staff_authority.sql'],
  ['20261208000200_staff_lifecycle.sql','202612080002_staff_lifecycle.sql'],
  ['20261208000300_staff_auth_events.sql','202612080003_staff_auth_events.sql']
];
for(const [target,source] of sourceMigrations){
  await copyFile(join(root,'supabase','migrations',source),join(migrationsDir,target));
}
await copyFile(join(root,'apply-create-order-hardening.sql'),join(migrationsDir,'20261208000400_create_order_hardening.sql'));

for(const name of await readdir(migrationsDir)){
  const sql=await readFile(join(migrationsDir,name),'utf8');
  assert.doesNotMatch(sql,/https?:\/\/[^\s"']+\.(?:supabase\.co|vercel\.app)/i,
    'The synthetic local migration set must not contain hosted service URLs.');
}
console.log('Prepared a test-only migration set from the checked-in Phase 1 SQL and a synthetic application schema.');

