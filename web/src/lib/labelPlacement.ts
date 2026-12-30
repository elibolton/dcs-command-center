export interface ProjectedLabel {
  id:string;
  x:number;
  y:number;
  offset:number;
  width:number;
  height:number;
  priority:number;
}
type Box={left:number;top:number;right:number;bottom:number};

// Use CSS pixels, independent of device pixel ratio. Keep picking all icons even when
// no label fits. Fixed priority and a stable tie-breaker avoid flicker on packet reorder.
export function placeLabels(labels:ProjectedLabel[], width:number, height:number) {
  const placed=new Map<string,Box>();
  const cells=new Map<number,Box[]>();
  const stride=Math.ceil(width/64)+1;
  const covered=(box:Box)=>{
    const keys:number[]=[];
    for(let y=Math.floor(box.top/64);y<=Math.floor(box.bottom/64);y++)
      for(let x=Math.floor(box.left/64);x<=Math.floor(box.right/64);x++) keys.push(y*stride+x);
    return keys;
  };
  for(const item of [...labels].sort((a,b)=>a.priority-b.priority || a.id.localeCompare(b.id))) {
    const {x,y,offset,width:w,height:h}=item;
    if(x<0||x>width||y<0||y>height||w>width||h>height) continue;
    const center=Math.max(0,Math.min(width-w,x-w/2));
    const middle=Math.max(0,Math.min(height-h,y-h/2));
    for(const [left,top] of [[center,y+offset],[center,y-offset-h],[x+offset,middle],[x-offset-w,middle]]) {
      const right=left+w,bottom=top+h;
      if(left<0||top<0||right>width||bottom>height) continue;
      const box={left,top,right,bottom},keys=covered(box);
      if(keys.some(k=>cells.get(k)?.some(b=>b.left<right && b.right>left && b.top<bottom && b.bottom>top))) continue;
      placed.set(item.id,box);
      for(const key of keys) {
        const cell=cells.get(key);
        if(cell) cell.push(box);
        else cells.set(key,[box]);
      }
      break;
    }
  }
  return placed;
}
