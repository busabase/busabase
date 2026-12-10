import { spawn } from "node:child_process";
import { expect, it } from "vitest";

const url = process.env.OBSERVATION_REDIS_TEST_URL;
it.skipIf(!url)(
  "uses real Redis readiness, 25 channels, and subscriber reconnect recovery",
  async () => {
    if (!url) throw new Error("Missing dedicated Redis fixture URL");
    const target = new URL(url);
    if (!["127.0.0.1", "localhost"].includes(target.hostname) || target.port !== "34026")
      throw new Error(
        "This fault test requires the dedicated observation Redis fixture on loopback :34026",
      );
    const source = `
    import assert from 'node:assert/strict';
    import { createClient } from 'redis';
    import { subscribeReadyRealtimeMessages, publishRealtimeMessage } from './realtime/index.ts';
    const warnings=[]; process.on('warning', warning => warnings.push(warning.name));
    const prefix='observation-ready-'+process.pid+'-';
    const admin=createClient({url:process.env.REDIS_URL}); admin.on('error',()=>{}); await admin.connect(); console.log('REDIS_STAGE admin');
    const until=async(check)=>{const deadline=Date.now()+10000;while(!await check()){assert(Date.now()<deadline,'Redis condition timed out');await new Promise(resolve=>setTimeout(resolve,25));}};
    let delivered=0; let recoveries=0;
    const subscriptions=Array.from({length:25},(_,index)=>subscribeReadyRealtimeMessages(prefix+index,()=>delivered++,{onRecovery:()=>recoveries++}));
    await Promise.all(subscriptions.map(subscription=>subscription.ready)); console.log('REDIS_STAGE ready');
    await publishRealtimeMessage(prefix+0,{value:1}); await until(()=>delivered===1);
    const clients=await admin.sendCommand(['CLIENT','LIST','TYPE','PUBSUB']);
    const id=String(clients).split('\\n').find(line=>line.includes('cmd=subscribe'))?.match(/(?:^| )id=(\\d+)/)?.[1];
    assert(id,'dedicated subscriber missing'); await admin.sendCommand(['CLIENT','KILL','ID',id]);
    await until(()=>recoveries>=25); console.log('REDIS_STAGE recovered');
    await publishRealtimeMessage(prefix+0,{value:2}); await until(()=>delivered===2);
    for(const subscription of subscriptions) subscription.unsubscribe();
    await until(async()=>{const values=await admin.sendCommand(['PUBSUB','NUMSUB',...Array.from({length:25},(_,index)=>prefix+index)]);return values.filter((_,index)=>index%2===1).every(value=>Number(value)===0);});
    assert(!warnings.includes('MaxListenersExceededWarning'));
    await admin.quit();
    console.log('OBSERVATION_REDIS_RESULT '+JSON.stringify({channels:25,delivered,recoveries,leakedSubscriptions:0,maxListenerWarnings:0}));
    process.exit(0);
  `;
    const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "--eval", source],
        {
          cwd: `${import.meta.dirname}/..`,
          env: { ...process.env, REDIS_URL: url },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let output = "";
      const timeout = setTimeout(() => child.kill("SIGTERM"), 20_000);
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr.on("data", (chunk) => {
        output += chunk;
      });
      child.on("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.on("exit", (code) => {
        clearTimeout(timeout);
        resolve({ code, output });
      });
    });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain('"leakedSubscriptions":0');
    expect(result.output).toContain('"maxListenerWarnings":0');
  },
  30_000,
);
