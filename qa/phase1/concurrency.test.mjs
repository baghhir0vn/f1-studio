import assert from 'node:assert/strict';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {test} from 'node:test';
const {default:Postgres}=await import(process.env.F1_PG_ENTRY?pathToFileURL(process.env.F1_PG_ENTRY):'embedded-postgres');
const file=name=>readFile(new URL(name,import.meta.url),'utf8');

test('independent connections cannot disable both active owners',async()=>{
    const portProbe=createServer();
    portProbe.listen(0,'127.0.0.1');
    await once(portProbe,'listening');
    const port=portProbe.address().port;
    await new Promise(resolve=>portProbe.close(resolve));
    const directory=await mkdtemp(join(tmpdir(),'f1-staff-test-'));
    const db=new Postgres({databaseDir:directory,port,user:'postgres',password:randomUUID(),authMethod:'scram-sha-256',
        postgresFlags:['-c','listen_addresses=127.0.0.1'],initdbFlags:['--encoding=UTF8','--locale=C'],
        persistent:false,onLog:()=>{}});
    const clients=[];
    try{
        await db.initialise();
        await db.start();
        for(let i=0;i<3;i++){
            const c=db.getPgClient('postgres','127.0.0.1');
            await c.connect();
            clients.push(c);
        }
        const [setup,first,second]=clients;
        await setup.query(await file('fixture.sql'));
        await setup.query(await file('../../supabase/migrations/202612080001_staff_authority.sql'));
        const ids=[randomUUID(),randomUUID()];
        for(const id of ids){
            await setup.query('insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())',[id,id+'@example.invalid']);
            await setup.query("insert into f1_staff.accounts(user_id,full_name,role,status) values($1,'Test sahibi','super_admin','active')",[id]);
        }
        await Promise.all([first.query('begin'),second.query('begin')]);
        const update="update f1_staff.accounts set status='disabled',disabled_at=now(),disabled_reason='test' where user_id=$1";
        await first.query(update,[ids[0]]);
        const denied=assert.rejects(second.query(update,[ids[1]]),/LAST_ACTIVE_OWNER/);
        await first.query('commit');
        await denied;
        await second.query('rollback');
        assert.equal((await setup.query("select count(*) from f1_staff.accounts where status='active' and role='super_admin'")).rows[0].count,'1');
    } finally{
        await Promise.all(clients.map(c=>c.end()));
        await db.stop();
    }
});
