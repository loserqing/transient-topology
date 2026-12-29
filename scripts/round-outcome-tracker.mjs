const validCount=value=>Number.isSafeInteger(value)&&value>=0;
const countersOf=state=>{
  const value=state.roundOutcomes;
  return value&&typeof value.scope==='string'&&value.scope.length>0&&value.scope.length<=100&&validCount(value.succeeded)&&validCount(value.failed)?value:null;
};

/** Pure accounting for sampled lifetime counters. The initial sample is a
 * baseline, so a restarted monitor never claims historical rounds as new work.
 * Legacy messages provide a marked lower bound, not proof of zero failures. */
export class RoundOutcomeTracker{
  constructor({startedAt=0}={}){
    this.startedAt=startedAt;this.successful=0;this.failed=0;this.counterSamples=0;this.legacySamples=0;
    this.lastCounters=null;this.baseline=null;this.lastLegacy=null;this.scopeChanges=0;this.counterResets=0;
    this.coverageReasons=new Set();this.seenFailures=new Set();this.legacyPending={succeeded:0,failed:0};
  }
  observe(state,{pid=null}={}){
    const counters=countersOf(state);let succeeded=0,failed=0,source;
    if(counters){
      source='server-counters';this.counterSamples++;
      if(!this.lastCounters){
        this.baseline={...counters};
        if(this.legacySamples)this.coverageReasons.add('counter-became-available-after-legacy-samples');
      }else if(counters.scope!==this.lastCounters.scope){
        succeeded=counters.succeeded;failed=counters.failed;this.scopeChanges++;
        // A process-scoped counter cannot recover its predecessor's final
        // unobserved interval. Persisted counters retain their original scope.
        this.coverageReasons.add('counter-scope-changed-unobserved-tail-possible');
      }else{
        const previous=this.lastCounters;
        succeeded=counters.succeeded>=previous.succeeded?counters.succeeded-previous.succeeded:counters.succeeded;
        failed=counters.failed>=previous.failed?counters.failed-previous.failed:counters.failed;
        if(counters.succeeded<previous.succeeded||counters.failed<previous.failed){this.counterResets++;this.coverageReasons.add('counter-decreased-within-scope');}
      }
      succeeded=Math.max(0,succeeded-this.legacyPending.succeeded);failed=Math.max(0,failed-this.legacyPending.failed);
      this.legacyPending={succeeded:0,failed:0};this.lastCounters={...counters};
      // Seed fallback deduplication too, so a subsequently missing counter
      // field cannot recount a failure already represented by these totals.
      for(const message of state.messages||[])if(message.provenance==='system'&&typeof message.jobId==='string'&&String(message.text||'').startsWith('本轮在这里结束：'))this.rememberFailure(message.jobId);
    }else{
      source='legacy-lower-bound';this.legacySamples++;this.coverageReasons.add('server-missing-cumulative-outcomes');
      const completed=validCount(state.completed)?state.completed:0;
      if(this.lastLegacy){
        const reset=state.worldEpoch!==this.lastLegacy.worldEpoch||pid!==this.lastLegacy.pid||completed<this.lastLegacy.completed;
        succeeded=reset?completed:completed-this.lastLegacy.completed;
      }
      for(const message of state.messages||[]){
        if(message.provenance!=='system'||typeof message.jobId!=='string'||!String(message.text||'').startsWith('本轮在这里结束：')||!Number.isFinite(message.at)||message.at<this.startedAt)continue;
        const id=message.jobId;if(this.seenFailures.has(id))continue;
        this.rememberFailure(id);
        failed++;
      }
      if(this.lastCounters){this.legacyPending.succeeded+=succeeded;this.legacyPending.failed+=failed;}
    }
    // Keep the fallback baseline current, including on counter-backed samples,
    // so a temporary legacy response cannot recount already observed successes.
    this.lastLegacy={completed:validCount(state.completed)?state.completed:0,worldEpoch:state.worldEpoch,pid};
    this.successful+=succeeded;this.failed+=failed;
    return {source,delta:{succeeded,failed},observed:{succeeded:this.successful,failed:this.failed},serverCounters:counters?{...counters}:null};
  }
  rememberFailure(id){this.seenFailures.add(id);while(this.seenFailures.size>256)this.seenFailures.delete(this.seenFailures.values().next().value);}
  summary(){
    return {successfulRounds:this.successful,failedRounds:this.failed,
      roundCounterBaseline:this.baseline,roundCounterLast:this.lastCounters,roundCounterSamples:this.counterSamples,legacyRoundSamples:this.legacySamples,
      roundCounterScopeChanges:this.scopeChanges,roundCounterResets:this.counterResets,
      roundCountCoverage:this.counterSamples>0&&this.coverageReasons.size===0?'complete':'partial',
      roundCountCoverageReasons:[...this.coverageReasons]};
  }
}
