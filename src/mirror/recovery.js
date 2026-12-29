/** Retry transient sensor/device failures without a retry storm or a permanent
 * failed state. A short successful initialization alone does not reset backoff.
 */
export class RecoveryBackoff {
  constructor({baseMs=1000,maxMs=60000,stableMs=30000}={}){
    this.baseMs=baseMs;this.maxMs=maxMs;this.stableMs=stableMs;this.reset();
  }
  reset(){this.failures=0;this.retryAt=Infinity;this.healthySince=null;}
  fail(now){
    this.failures=Math.min(16,this.failures+1);this.healthySince=null;
    this.retryAt=now+Math.min(this.maxMs,this.baseMs*2**(this.failures-1));
    return this.retryAt;
  }
  due(now){return now>=this.retryAt;}
  started(){this.retryAt=Infinity;}
  succeeded(now){
    if(this.healthySince===null)this.healthySince=now;
    if(now-this.healthySince>=this.stableMs){this.failures=0;this.retryAt=Infinity;}
  }
}
