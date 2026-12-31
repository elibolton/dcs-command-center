import type {DatabaseSync} from 'node:sqlite';
import type {SlotRule} from './slotAccess.js';

export class Credits {
  constructor(private db:DatabaseSync){
    db.exec(`CREATE TABLE IF NOT EXISTS pilot_credits(
      id INTEGER PRIMARY KEY,pilot TEXT NOT NULL,at INTEGER NOT NULL,kind TEXT NOT NULL,
      delta INTEGER NOT NULL,balance INTEGER NOT NULL CHECK(balance BETWEEN 0 AND 1000000000),
      reason TEXT NOT NULL,actor TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS credit_history ON pilot_credits(pilot,id DESC);`);
  }

  account(pilot:string){
    if(!this.db.prepare('SELECT 1 FROM players WHERE public_id=?').get(pilot))return;
    const entries=this.db.prepare(`SELECT id,at,kind,delta,balance,actor,reason FROM pilot_credits
      WHERE pilot=? ORDER BY id DESC LIMIT 50`).all(pilot);
    const earned=Number(this.db.prepare(`SELECT total(delta) earned FROM pilot_credits WHERE pilot=? AND kind='earn'
      AND id>coalesce((SELECT max(id) FROM pilot_credits WHERE pilot=? AND kind='reset'),0)`).get(pilot,pilot)?.earned);
    return {entries,balance:Number(entries[0]?.balance??0),revision:Number(entries[0]?.id??0),earned,level:1+Math.floor(earned/100)};
  }

  post(actor:string,body:Record<string,unknown>){
    const {pilot,kind,amount,revision,reason}=body;
    if(typeof pilot!=='string'||typeof kind!=='string'||!['earn','spend','adjust','reset'].includes(kind)||
       typeof reason!=='string'||!reason.trim()||reason.length>120||/[\x00-\x1f]/.test(reason)||
       typeof amount!=='number'||!Number.isSafeInteger(amount)||Math.abs(amount)>1000000||
       (kind==='reset'?amount!==0:kind==='adjust'?amount===0:amount<=0))return false;
    const account=this.account(pilot);
    if(!account||account.revision!==revision)return false;
    const delta=kind==='reset'?-account.balance:kind==='spend'?-amount:amount;
    const balance=account.balance+delta;
    if(balance<0||balance>1000000000)return false;
    return !!this.db.prepare(`INSERT INTO pilot_credits(pilot,at,kind,delta,balance,reason,actor)
      SELECT ?,?,?,?,?,?,? WHERE coalesce((SELECT max(id) FROM pilot_credits WHERE pilot=?),0)=?`)
      .run(pilot,Date.now(),kind,delta,balance,reason.trim(),actor,pilot,revision).changes;
  }

  // Extra grants are ephemeral. Never persist earned access in an explicit UCID list.
  grants(rules:SlotRule[]){
    if(!rules.some(r=>r.enabled&&r.credits))return rules;
    const balances=this.db.prepare(`SELECT p.ucid,c.balance FROM pilot_credits c JOIN players p ON p.public_id=c.pilot
      WHERE c.id IN (SELECT max(id) FROM pilot_credits GROUP BY pilot) AND c.balance>0`).all();
    return rules.map(rule=>!rule.enabled||!rule.credits?rule:{...rule,ucids:[...rule.ucids,
      ...balances.filter(b=>Number(b.balance)>=rule.credits!).map(b=>String(b.ucid))]});
  }
}
