import { it, expect } from 'vitest';
import { placeLabels } from './labelPlacement';

it.each([[390,300],[1024,640],[1366,620],[1920,900]])('keeps selected and ownship labels legible at %i px',(w,h)=>{
  const items=Array.from({length:300},(_,i)=>({
    id:'flight-'+i, x:w/2+Math.round(Math.cos(i)*(i%120)),y:h/2+Math.round(Math.sin(i)*(i%90)),
    offset:17,priority:2,width:110,height:36
  }));
  items.push({...items[0],id:'selected',priority:0},{...items[0],id:'ownship',priority:1});
  const result=placeLabels(items,w,h);
  expect(result.has('selected')).toBe(true);
  expect(result.has('ownship')).toBe(true);
  expect(result.size).toBeLessThan(items.length);
  expect([...placeLabels(items.reverse(),w,h)]).toEqual([...result]);
  const boxes=[...result.values()];
  boxes.forEach((a,i)=>{
    expect(a.left>=0 && a.right<=w && a.top>=0 && a.bottom<=h).toBe(true);
    for(const b of boxes.slice(i+1))
      expect(a.right<=b.left || a.left>=b.right || a.bottom<=b.top || a.top>=b.bottom).toBe(true);
  });
});
it('keeps labels at the viewport edge in view and skips off-screen objects',()=>{
  const item={id:'edge',priority:1,x:1,y:295,offset:15,width:130,height:36};
  const labels=placeLabels([item,{...item,id:'out',x:-1}],390,300);
  expect([...labels.keys()]).toEqual(['edge']);
  expect(labels.get('edge')?.left).toBe(0);
});
