import {it,expect,vi} from 'vitest';
import {mkdtempSync,writeFileSync,rmSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseRadio,Radio,radioConfigs} from '../src/radio.js';

const client={Name:'Ace',ClientGuid:'private',RadioInfo:{radios:[{freq:251000000},{freq:255000000,enc:true},{freq:270000000}]}};
const data=JSON.stringify({Clients:[client]});
it('allows only configured clear radios and never exposes client identifiers',()=>{
  expect(parseRadio('\uFEFF'+data,[251,255])).toEqual([{name:'Ace',mhz:[251]}]);
  expect(()=>parseRadio('{}',[])).toThrow();
});
it('handles missing, stale and malformed exports independently, with opt-in roster and fixed actions',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'srs-'));
  try{
    const file=join(dir,'clients-list.json'),audio=join(dir,'DCS-SR-ExternalAudio.exe');
    const cfg={server:'pg',file,publicMHz:[251],reminder:true,service:'SRS-pg',audio,announceMHz:251};
    const run=vi.fn(async()=>true);
    expect(()=>radioConfigs(JSON.stringify([{...cfg,service:'unrelated'}]))).toThrow();
    const radio=new Radio(radioConfigs(JSON.stringify([{...cfg,shareRoster:true},{...cfg,server:'af'}])),run);
    await radio.refresh();
    expect(radio.summary('pg')).toContain('unavailable');
    expect(radio.reminder('pg','T')).toBeUndefined();
    writeFileSync(file,data);
    await radio.refresh();
    expect(radio.visible(()=>['Ace'])).toEqual([{server:'pg',name:'Ace',mhz:[251]}]);
    expect(radio.visible(()=>['Ace','Ace'])).toEqual([]);
    expect(radio.visible(()=>[])).toEqual([]);
    expect(radio.reminder('pg','T')).toContain('connect');
    const pilots=[{ucid:'one',name:'T',coalition:'blue'},{ucid:'two',name:'Ace',coalition:'red'}];
    expect(radio.check('pg',1,pilots,0)).toEqual([]);
    expect(radio.check('pg',1,pilots,89999)).toEqual([]);
    expect(radio.check('pg',1,pilots,90000)).toEqual([{targetUcid:'one',message:expect.stringContaining('connect')}]);
    expect(radio.check('pg',1,pilots,190000)).toEqual([]);
    expect(radio.check('pg',2,pilots,200000)).toEqual([]);
    expect(radio.reminder('pg','Ace')).toBeUndefined();
    await expect(radio.act({action:'stop',server:'pg',confirm:'af'})).rejects.toThrow();
    await radio.act({action:'stop',server:'pg',confirm:'pg'});
    expect(run).toHaveBeenCalledWith(expect.stringMatching(/sc.exe$/),['stop','SRS-pg']);
    await expect(radio.act({action:'start',server:'pg',confirm:'pg'})).rejects.toThrow();
    await radio.act({action:'announce',server:'af',confirm:'af',text:'Check in'});
    expect(run).toHaveBeenCalledWith(audio,['-t','Check in','-f','251','-m','AM','-c','2']);
    utimesSync(file,1,1);await radio.refresh();
    expect(radio.visible(()=>['Ace'])).toEqual([]);
    expect(radio.check('pg',2,pilots,310000)).toEqual([]);
    writeFileSync(file,'{');await radio.refresh();
    expect(radio.summary('pg')).toContain('stale');
  }finally{rmSync(dir,{recursive:true,force:true})}
});
