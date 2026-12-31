// Run after npm run build. Chrome by default, or DCS_TEST_BROWSER=webkit.
const { chromium, webkit } = require('playwright-core');
const engine = process.env.DCS_TEST_BROWSER || 'chrome';
if (!['chrome', 'webkit'].includes(engine)) throw Error('Expected chrome or webkit');
const assert = require('node:assert/strict');
const path = require('node:path');
const dist = path.resolve(__dirname, '../dist');
const base = 'http://127.0.0.1:61987';
async function check(browser, width, height, touch) {
  const page = await browser.newPage({ viewport: {width, height}, hasTouch: touch, reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let expectedChunkError = false;
  page.on('console', m => {
    const message = m.text();
    if (expectedChunkError && /Failed to fetch dynamically imported module|Importing a module script failed/.test(message)) {
      expectedChunkError = false;
      return;
    }
    if (/TypeError|ReferenceError|same key/.test(message)) errors.push(message.slice(0,220));
  });
  const servers = ['alpha','bravo'].map((serverId,i) => ({ serverId, serverName: 'Training Wing '+(i+1), missionSession: 11, missionName: 'Exercise', theatre:'Syria',
    lastSeen: Date.now(), online:true, missionTime: 321, startTime: 0, playerCount: 2, airCount: 0, groundCount: 0 }));
  let live, hold = false, revoked = false;
  await page.routeWebSocket('**/ws**', ws => {
    live = ws;
    ws.send(JSON.stringify({type:'servers',servers,ts:Date.now()}));
    ws.onMessage(raw => {
      const msg = JSON.parse(raw);
      if(hold || msg.type !== 'subscribe') return;
      const summary = servers.find(s => s.serverId === msg.serverId);
      const exercise = width===1366 && summary.serverId==='bravo';
      const weapons = exercise ? [{id:'test',type:'AIM-120C',launcher:'Viper',coalition:'blue',lat:35,lon:36,alt:4000,spd:300,hdg:5,updatedAt:Date.now()}] : [];
      const foothold = exercise ? {active:true,blueCredits:300,redCredits:100,blueZones:1,redZones:0,neutralZones:0,totalZones:1,
        connections:[],playerContributions:{},jtacs:[],csars:[],sideMissions:[],supportAssets:[],alerts:[],
        zones:[{name:'Delta Field',lat:35,lon:36,altM:42,radiusM:1500,side:'blue',level:1,maxLevel:3,active:true,
          criticalAlive:1,criticalTotal:1,isFrontline:true,needsCapture:false,needsRepair:false,
          defenders:{total:0,sam:0,armor:0,infantry:0,air:0,unitIds:[]}}]} : undefined;
      const units = exercise ? [['Idlib',35.93,36.63],['Hama',35.14,36.75]].flatMap(([town,y,x])=>
        Array.from({length:180},(_,i)=>{
          const name=town+'-'+i, air=i<20;
          return {name,id:name,group:town+' group '+Math.floor(i/4),type:air?'F-16C_50':'T-72B',
            player:air?name:'',coalition:air?'blue':'red',cat:air?'plane':'ground',
            lat:y+(i%15-7)*0.004,lon:x+(Math.floor(i/15)-5)*0.005,alt:air?2500:120,
            spd:0,hdg:i*2,vs:0,fuel:0.75,life:1,radar:false,updatedAt:Date.now()};
        })) : [];
      summary.airCount=units.filter(u=>u.cat==='plane').length;
      summary.groundCount=units.length-summary.airCount;
      ws.send(JSON.stringify({type:'snapshot',ts:Date.now(),data:{summary,players:[],units,weapons,foothold,airbases:[],marks:[],events:[],trails:{}}}));
    });
  });
  let scans = 0;
  const start = 1_800_000_000_000;
  const end = start + 3600_000;
  let retries = 0;
  let statLoads = 0;
  let engineRequests = 0;
  await page.route('**/*',async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if(url.origin !== base) return route.abort();
    // WebKit requests MapLibre's worker through a same-origin blob URL.
    if(url.protocol === 'blob:') return route.continue();
    if(p === '/manifest.webmanifest') return route.fulfill({path:path.join(dist,p)});
    if(p === '/') return route.fulfill({path:path.join(dist,'index.html')});
    if(width===1366 && p.startsWith('/assets/StatsView-') && ++statLoads===1) {
      expectedChunkError = true;
      return route.fulfill({status:404,body:'Chunk from previous deployment'});
    }
    if(p.startsWith('/assets/maplibre-') && p.endsWith('.js')) engineRequests++;
    if(p.startsWith('/assets/'))return route.fulfill({path:path.join(dist,p)});
    if(p==='/api/admin/v1/mission-preset')return route.fulfill({json:route.request().method()==='GET'?
      {state:'idle',weather:['clear','few'],times:['dawn','night']}:
      {file:'Training.miz',token:'check',changes:['clear skies'],password:'Unchanged',intervalHours:0,reservations:[]}});
    if(p==='/api/admin/v1/extensions'){
      const body=route.request().postDataJSON();
      const templates={welcome:{when:'First visit',threshold:1,message:'Briefing',actions:['brief']}};
      if(body?.action==='preview')return route.fulfill({json:{sample:body.manifest.message,token:'preview'}});
      return route.fulfill({json:{servers:['bravo'],templates,items:body?.action==='install'?
        [{id:'r1',current:body.manifest,revision:1,active:false,errors:0}]:[]}});
    }
    if (p === '/api/staff/me') return revoked ? route.fulfill({status:401,json:{error:'Session expired'}}) :
      route.fulfill({json:{expires:Date.now()+30000,servers:[{id:'bravo',name:'Bravo',role:'server administrator',online:true,count:1,mission:11,
        flight:'HAWK',editPlan:true,plan:{mission:11,revision:1,callsign:'Hawk',lead:'Falcon',wingmen:'Two',radio:'251',
          knots:300,burn:3600,points:[{kind:'waypoint',name:'Start',lat:35,lon:36},{kind:'target',name:'End',lat:36,lon:36}]},
        pilots:[{id:'2',key:'selection',name:'Kodiak'}]}]}});
    if (p === '/api/admin/missions/bravo') return route.fulfill({json:{serverId:'bravo',dir:'missions',missions:[
      {name:'Training.miz',sizeBytes:100,modifiedAt:start}
    ]}});
    if (p === '/api/admin/missions/bravo/playlist') return route.fulfill({json:{
      config:{mode:'ordered',minutes:0,voting:false,entries:[]},revision:'',reason:'No missions',choices:[]
    }});
    if (p === '/api/admin/discord/channels') return route.fulfill({json:{ready:false}});
    if (p === '/api/admin/overview') return route.fulfill({json:{
      managedServers:servers.map(s=>({...s,state:'running',pid:101,ramMb:2048})),
      serverDetailsById:Object.fromEntries(servers.map(s=>[s.serverId,{...s,players:[]}])) ,
      schedules:servers.map(s=>({serverId:s.serverId,restartIntervalHours:0,waitUntilEmpty:true,nextRestartAt:null})),
      chat:[],recentActions:[{at:Date.now(),action:'Test action',server:'alpha',outcome:'Accepted'}]
    }});
    if (p === '/api/admin/health-history') return route.fulfill({json:{samples:[1,2].map(i=>({
      at:Date.now()+i*60000,hostname:'Local test',online:true,fps:50+i,warning:'Low disk space'
    }))}});
    if (p === '/api/admin/campaigns') {
      const objectives=[{name:'Idlib',side:'blue',front:true}];
      return route.fulfill({json:url.searchParams.has('id')?{leaders:[],events:[],samples:[{at:start,objectives},{at:end,objectives:[{name:'Hama',side:'red'}]}]}:
        {mission:'Exercise',session:11,campaigns:[{id:'one',name:'Exercise',mission:'Exercise',adapter:'Foothold'}],sources:[]}});
    }
    if (p === '/api/admin/debriefs') {
      const mission={mission:11,name:'Exercise',started:start};
      return route.fulfill({json:url.searchParams.has('session')?{mission,summary:{participants:2,sorties:1,losses:1,captures:0,friendly:0},
        pilots:[],weapons:[],engagements:[],route:[{at:start,id:1,pilot:'Viper',lat:35,lon:36,alt:200}]}:{missions:[mission]}});
    }
    if (p === '/api/admin/flights/passes') return route.fulfill({json:{flights:[{
      flight:1,at:start+4000,takeoff:start,carrier:'CVN',actor:'Owner',grade:'OK',wire:3,result:'Trap',pilot:'Viper',aircraft:'FA-18C',archive:'test'
    }]}});
    if (p === '/api/admin/flights') return route.fulfill({json:{flights:[{
      id:1,aircraft:'FA-18C_hornet',pilot:'Viper',takeoff:start,airborneMs:4000,outcome:'land',route:[],
      weapons:[{weapon:'test',shots:1,hits:2,kills:1}]
    }]}});
    if(p === '/api/admin/chat') {
      assert.equal(route.request().postDataJSON().serverId,'bravo');
      return route.fulfill({status:409,json:{ok:false,error:'Test rejection'}});
    }
    if (p === '/api/admin/history') return route.fulfill({json:{sessions:[],actions:[]}});
    if (p === '/api/replay') {
      if (!url.searchParams.has('from')) return route.fulfill({json:{start,end,serverId:'bravo',missionSession:11,events:[
        {t:start+60000,event:{id:'first',kind:'kill',actor:'Viper',target:'Tank'}}
      ]}});
      const from = Number(url.searchParams.get('from'));
      const to = Number(url.searchParams.get('to'));
      if (from === end - 305000 && ++retries === 1) return route.fulfill({status:503});
      const frames=[];
      for (let t=start;t<=end;t+=2000) if (t>=from && t<=to && (t<start+1800000 || t>start+1830000)) {
        frames.push({t,ground:true,units:[],weapons:[]});
      }
      return route.fulfill({json:{frames,info:{}}});
    }
    if(p === '/api/setup/discover'){
      scans++;
      return route.fulfill({json:{isSimulatedDiscovery:true, discoveredServers:[{folderName:'DCS.dev',savedGamesPath:'dev',suggestedServerName:'Original',suggestedServerId:'dev',suggestedCommandPort:41236,footholdSaves:[]}]}});
    }
    if (p === '/api/stats/flights') return route.fulfill({json:{flights:[{server:'alpha',aircraft:'F-16C_50',airborneMs:60000,outcome:'land',takeoff:start,kills:1}]}});
    const metric=url.searchParams.get('metric');
    if(metric==='kills_air') await new Promise(r=>setTimeout(r,350));
    const pilots = [1,2].map(i=>({publicId:String(i), lastName:'Viper', killsAir:i, killsSam:i, killsGround:0, connectedSec:0, airborneSec:0, combatSec:0,
      flightSec:0, totalKills:2*i, deaths:1, landings:metric==='landings'?i*4:0}));
    return route.fulfill({json:{pilots,entries:[],campaigns:[],servers:[],authorized:true, authRequired:false}});
  });
  const button = name=>page.getByRole('button',{name,exact:true});
  await page.goto(base+'/?view=stats');
  await button('Landings').click();
  expectedChunkError = false;
  if (width === 1366) assert.equal(statLoads,2,'exactly one reload after a missing bundle');
  await page.locator('tbody tr').first().waitFor();
  await button('Air-to-Air').click();
  await button('Landings').click();
  await page.waitForTimeout(480);
  assert.deepEqual(await page.locator('tbody td:nth-child(3)').allTextContents(), ['4','8']);
  const box = await page.locator('tbody td:nth-child(3)').first().boundingBox();
  assert(box && box.x + box.width <= width,'metric outside screen');
  await page.locator('tbody button').first().click();
  await page.getByText('4 landings observed').waitFor();
  await page.getByLabel('Flight aircraft').selectOption('F-16C_50');
  await page.getByText('1 of 1 observations',{exact:false}).waitFor();
  assert.equal(engineRequests,0,'MapLibre loaded while reading pilot statistics');
  await button('Map').click();
  await page.waitForURL(base+'/');
  await page.getByLabel('Select DCS Server').selectOption('bravo');
  await page.getByText('00:05:21',{exact:false}).first().waitFor();
  await button('Server details').click();
  await page.getByText(width===1366?'2 pilots · 40 air · 320 surface':'2 pilots · 0 air · 0 surface').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#server-details').waitFor({state:'hidden'});
  if (width <= 704) await button('Layers').click();
  else await button('Expand Layer Controls').click();
  for (const mode of ['High contrast tactical map','Topographic map','Satellite imagery','Dark tactical map']) {
    await button(mode).click();
    assert.equal(await button(mode).getAttribute('aria-pressed'),'true');
  }
  if (width===1366) {
    await button('Dark tactical map').press('Escape');
    assert(await button('Expand Layer Controls').evaluate(el=>el===document.activeElement));
    await page.keyboard.press('Enter');
    assert(await button('Collapse panel').evaluate(el=>el===document.activeElement));
    // On macOS, WebKit uses Option+Tab to include buttons in keyboard navigation.
    await page.keyboard.press(engine === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab');
    assert(await button('Dark tactical map').evaluate(el=>el.matches(':focus-visible')));
    assert(await page.evaluate(()=>matchMedia('(prefers-reduced-motion: reduce)').matches));
  }
  await page.getByLabel('Map preset').selectOption('GCI');
  await button('Save custom').click();
  await page.getByText('Custom layers saved').waitFor();
  await page.getByLabel('Map preset').selectOption('Custom');
  await button('Focus · F').click();
  await button('Restore controls · F').click();
  await page.waitForFunction(() => {
    const panel = document.querySelector('aside');
    const header = document.querySelector('header[data-hud]');
    const bottom = document.querySelector('[data-hud="bottom"]');
    return panel && header && bottom && panel.getBoundingClientRect().top >= header.getBoundingClientRect().bottom &&
      panel.getBoundingClientRect().bottom <= bottom.getBoundingClientRect().top;
  });
  if (width <= 704) {
    await button('Search').click();
    await page.getByRole('dialog').waitFor();
    await button('Events').click();
    assert.equal(await page.getByRole('dialog').count(),0);
    await page.getByLabel('Mission log').waitFor();
  }
  const overflow = await page.locator('header[data-hud] > div').evaluateAll(nodes=>nodes.map(n=>n.scrollWidth-n.clientWidth));
  assert(overflow.every(x=>x<3), 'header overflow '+overflow);
  const badge = await page.locator('header [role=status]').boundingBox();
  const select = await page.getByLabel('Select DCS Server').boundingBox();
  assert(badge.x >= select.x + select.width || badge.y >= select.y + select.height, 'freshness badge covers the selector');
  assert(engineRequests>0,'map engine was never requested');
  await page.waitForFunction(()=>performance.getEntriesByName('dcs-map-startup').length>0);
  console.log('Map startup',width,await page.evaluate(()=>Math.round(performance.getEntriesByName('dcs-map-startup').at(-1).duration)),'ms');
  const shot = await page.screenshot({path:process.env.SHOTS ? path.join(process.env.SHOTS,'map-'+width+'.png') : undefined});
  assert.equal(shot.readUInt32BE(16),width);
  assert.equal(shot.readUInt32BE(20),height);
  assert(shot.length>5000,'empty map screenshot');
  if (width === 1366) {
    const search = page.getByRole('combobox',{name:'Find a pilot, unit or Foothold zone'});
    await button('Ground').click();
    for(const city of ['Idlib','Hama']){
      await search.fill(city+'-0');
      await page.locator('[role=option]').first().waitFor();
      await search.press('Enter');
      await page.waitForTimeout(1500);
      if(process.env.SHOTS)await page.screenshot({path:path.join(process.env.SHOTS,city+'.png')});
      await page.keyboard.press('Escape');
    }
    await search.fill('Delta Field');
    await search.press('Enter');
    await page.getByRole('dialog',{name:'Zone strike brief'}).waitFor();
    await button('Close Strike Brief').click();
    await button('Collapse panel').click();
    await button('List view').click();
    await page.getByRole('group',{name:'What to list'}).getByRole('button',{name:'Weapons'}).click();
    await page.getByRole('button',{name:/AIM-120C/}).click();
    await page.getByRole('dialog',{name:'Weapon details'}).waitFor();
    await page.getByRole('dialog',{name:'Weapon details'}).getByLabel('Close',{exact:true}).click();
    await button('Replays').click();
    await button('Pause').click();
    await page.getByText('Recording request failed.', {exact:false}).waitFor();
    await page.getByText('Recording request failed.', {exact:false}).waitFor({state:'hidden', timeout:12000});
    assert(retries>=2);
    const slider = page.getByLabel('Replay position');
    for(const offset of [0, 1805000, 3600000, 120000, 3400000, 0]) {
      await slider.evaluate((node,value)=>{
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(node,value);
        node.dispatchEvent(new Event('input',{bubbles:true}));
      },start+offset);
      if (offset===1805000) await page.getByText('Recording unavailable at this time').waitFor();
      else await page.getByText('Recording unavailable at this time').waitFor({state:'hidden'});
      assert.equal(Number(await slider.inputValue()),start+offset);
    }
    await page.getByLabel('Seek to engagement').selectOption(String(start+60000));
    assert.equal(Number(await slider.inputValue()),start+60000);
    const link=new URL(await page.getByRole('link',{name:'Time link'}).getAttribute('href'));
    assert.deepEqual(Object.fromEntries(link.searchParams),{server:'bravo',replay:String(start+60000),session:'11'});
    await button('Back to the live map').click();
  }
  if(touch){
    const sizes=width===1024?[[768,1024],[512,768],[1024,768]]:[[844,390],[390,844]];
    for(const [w,h] of sizes){
      await page.setViewportSize({width:w,height:h});
      await page.waitForFunction(([w,h])=>{
        const canvas=document.querySelector('canvas.maplibregl-canvas');
        const bounds=canvas?.getBoundingClientRect();
        return bounds&&Math.abs(bounds.width-w)<3&&bounds.height>h/2;
      },[w,h]);
      const clock=await page.getByText('00:05:21',{exact:false}).first().boundingBox();
      assert(clock&&clock.x>=0&&clock.x+clock.width<=w&&clock.y+clock.height<=h,'mission clock at '+w+'x'+h);
      assert.equal(await page.getByLabel('Select DCS Server').inputValue(),'bravo');
      const overflow=await page.locator('header[data-hud] > div').evaluateAll(nodes=>nodes.map(n=>n.scrollWidth-n.clientWidth));
      assert(overflow.every(x=>x<3),'rotated header '+w+'x'+h+' '+overflow);
    }
    const previous=live;
    await previous.close();
    await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
    await page.waitForTimeout(2500);
    assert.notEqual(live,previous,'did not reconnect after page restore');
    await page.getByText('00:05:21',{exact:false}).first().waitFor();
    assert.equal(await page.getByLabel('Select DCS Server').inputValue(),'bravo');
  }
  hold = true;
  live.send(JSON.stringify({type:'servers',ts:Date.now(),servers:servers.map(s=>({...s,missionSession:12}))}));
  await page.getByText('00:05:21',{exact:false}).first().waitFor({state:'hidden'});
  hold = false;
  await page.goto(base+'/?view=admin');
  await page.getByText('Fleet overview',{exact:true}).waitFor().catch(async e=>{console.log(errors,(await page.locator('body').innerText()).slice(0,450));throw e;});
  const fleet = page.getByRole('region',{name:'Fleet overview'});
  const pick = n=>fleet.getByRole('button',{name:new RegExp('Training Wing '+n)});
  await pick(1).click();
  await page.getByText('Chat target · alpha').waitFor();
  const draft = page.getByPlaceholder('Send message into DCS in-game chat...');
  await draft.fill('unsent');
  page.once('dialog',dialog=>dialog.dismiss());
  await pick(2).click();
  assert.equal(await draft.inputValue(),'unsent');
  page.once('dialog',dialog=>dialog.accept());
  await pick(2).click();
  await page.getByText('Chat target · bravo').waitFor();
  assert.equal(await draft.inputValue(),'');
  await draft.fill('rejected');
  await draft.press('Enter');
  await page.getByText('Test rejection').waitFor();
  assert.equal(await draft.inputValue(),'rejected');
  await draft.fill('');
  if(process.env.SHOTS) await page.screenshot({path:path.join(process.env.SHOTS,'fleet-'+width+'.png')});
  if(width===1366) {
    await page.getByText('Schedule',{exact:true}).click();
    await page.getByText('Set a daily restart').click();
    await page.getByLabel('Time zone',{exact:true}).fill('Invalid/Zone');
    await button('Apply daily schedule').click();
    await page.getByText('Enter UTC',{exact:false}).waitFor();
    page.once('dialog',d=>d.accept());
  }
  await fleet.getByRole('button',{name:/health/i}).click();
  await page.getByText('Health · bravo').waitFor();
  await page.getByText('Low disk space').waitFor();
  await page.getByRole('img',{name:/Simulation, minimum 51/}).waitFor();
  await page.getByRole('button',{name:/Admin menu/}).click();
  await page.getByRole('dialog',{name:'Admin sections'}).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog',{name:'Admin sections'}).waitFor({state:'hidden'});
  await page.getByRole('button',{name:/Admin menu/}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Sortie logbook'}).click();
  await page.getByText('Sortie logbook · bravo').waitFor();
  await page.getByText('1 shots',{exact:false}).waitFor({state:'attached'});
  await page.getByText(/Greenie Board/).click();
  await page.getByRole('button',{name:'Sortie #1',exact:true}).click();
  await page.getByText('Record a carrier approach',{exact:true}).waitFor();
  assert.match(await page.getByRole('link',{name:'Replay approach'}).getAttribute('href'),/server=bravo&archive=test/);
  await page.getByText('Mission debriefs',{exact:true}).click();
  await page.getByLabel('Mission report',{exact:true}).selectOption('11');
  await page.getByRole('img',{name:'Observed flight path, north up'}).waitFor();
  await page.getByRole('button',{name:/Admin menu/}).click();
  await page.getByRole('dialog').getByRole('button',{name:/Missions & Backups/}).click();
  await page.getByText(/Startup mission preset/).click();
  await button('Preview launch').click().catch(async e=>{console.log(errors,await page.locator('details').filter({hasText:'Startup mission preset'}).first().evaluate(el=>[el.open,el.textContent]));throw e});
  await button('Queue for next start').waitFor();
  await page.getByText(/Startup mission preset/).click();
  await page.getByText(/Mission playlist/).click();
  await page.getByLabel('Add mission',{exact:true}).selectOption('Training.miz');
  await page.getByText('1. Training.miz').waitFor();
  await button('Discard').click();
  await page.getByText('1. Training.miz').waitFor({state:'hidden'});
  await page.getByRole('button',{name:/Admin menu/}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Campaign timeline'}).click();
  await page.getByText('Hama',{exact:true}).waitFor();
  await page.getByLabel('Campaign observation').press('Home');
  await page.getByText('Idlib',{exact:true}).waitFor();
  await button('Play changes').click();
  await page.getByText('Hama',{exact:true}).waitFor();
  await page.getByRole('button',{name:/Admin menu/}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Rules & extensions'}).click();
  await button('First visit').click();
  await button('Preview').click();
  await button('Save disabled').click();
  await page.getByText(/Disabled · v1/).waitFor();
  await page.goto(base+'/?view=setup');
  await button('Look again').waitFor();
  await button('Next').click();
  await page.locator('#name-0').fill('Edited');
  await button('Back').click();
  const before=scans;
  await button('Look again').click();
  await page.waitForTimeout(200);
  assert(scans>before);
  await button('Next').click();
  assert.equal(await page.locator('#name-0').inputValue(),'Edited');
  await page.goto(base+'/?staff');
  await page.getByText('Kodiak · #2').waitFor();
  assert.equal(await page.locator('main').evaluate(el=>el.scrollWidth <= el.clientWidth),true);
  await page.getByText('Flight HAWK · revision 1').waitFor();
  await button('Edit plan').click();
  await button('Add point').click();
  assert.equal(await page.getByLabel('Latitude',{exact:true}).count(),3);
  await button('Cancel').click();
  await page.getByLabel('Reason').selectOption('Disruption');
  page.once('dialog',d=>d.dismiss());
  await button('Kick').click();
  revoked=true;
  await button('Refresh').click();
  await page.getByText('Sign in with Discord').waitFor();
  assert.equal(await button('Kick').count(),0);
  assert.equal(await button('Print kneeboard').count(),0);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('Passed',width,height,touch?'touch':'mouse');
}
(async()=>{
  const browser = engine === 'webkit'
    ? await webkit.launch({headless:true})
    : await chromium.launch({channel:'chrome',headless:true});
  try { for(const size of [[390,844,true],[1024,768,true],[1366,768,false],[1920,1080,false]]) await check(browser,...size); }
  finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
