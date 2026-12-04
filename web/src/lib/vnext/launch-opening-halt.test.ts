import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {deriveLaunchSuspendedOpening} from './launch-opening-halt.ts';
import {evaluateLaunchOutcome,type LaunchOutcomeInput} from './launch-outcomes.ts';

const policyRevision='b'.repeat(64);
const source='https://www.twse.com.tw/exchangeReport/TWTAWU?response=open_data';
const header='編號,證券代號,證券名稱,暫停交易日期,暫停交易時間,恢復交易日期,恢復交易時間';
const rowCapture=(line:string,clocks={observedAt:'2026-11-15T10:00:00Z',recordedAt:'2026-11-15T10:00:01Z'})=>{
  const body=Buffer.from(header+'\n'+line+'\n','utf8');
  return {market:'TWSE' as const,url:source,sha256:createHash('sha256').update(body).digest('hex'),body,...clocks};
};
const next={session:'2026-11-13',openAt:'2026-11-13T01:00:00Z',closeAt:'2026-11-13T05:30:00Z',
  knownAt:'2026-11-13T07:00:00Z',status:'completed' as const};
const input:LaunchOutcomeInput={scope:'historical_price_replay',asOf:'2026-11-15T10:01:00Z',basisRevision:policyRevision,calendarRevision:policyRevision,
 signal:{rankingRunId:'00000000-0000-4000-8000-000000000010',firstRankingRunId:'00000000-0000-4000-8000-000000000010',
  market:'TWSE',symbol:'5310',session:'2026-11-12',cutoff:'2026-11-12T13:30:00Z',priceRevision:policyRevision,inputHash:policyRevision,
  rawClose:'100',normalizedClose:'100'},
 sessions:[next],bars:[],opening:null};

test('halt spans the first regular open and stays separate from the research pricing gap',()=>{
  const capture=rowCapture('1,5310,範例,1151113,080000,1151116,080000');
  const opening=deriveLaunchSuspendedOpening(input,capture);
  assert.equal(opening?.reason,'suspended');
  assert.equal(opening?.knownAt,capture.recordedAt);
  const result=evaluateLaunchOutcome({...input,opening});
  assert.equal(result.execution.status,'unfillable');
  assert.equal(result.execution.nextSession,next.session);
  assert.equal(result.execution.fill,null);
  assert.equal(result.research.barrier20.state,'price_data_gap');
});

test('no linked halt interval gives no fill and a resumption at the auction is not a halt',()=>{
  for(const row of ['1,5310,範例,1151113,080000,,','1,5310,範例,1151113,080000,1151113,090000',
    '1,5330,範例,1151113,080000,1151116,080000','1,5310,範例,1151113,090001,1151116,080000']){
    assert.equal(deriveLaunchSuspendedOpening(input,rowCapture(row)),null);
  }
});
test('a later capture is excluded from a past cutoff and invalid source bytes are refused',()=>{
  const capture=rowCapture('1,5310,範例,1151113,080000,1151116,080000');
  assert.equal(deriveLaunchSuspendedOpening({...input,asOf:'2026-11-13T13:30:00Z'},capture),null);
  assert.throws(()=>deriveLaunchSuspendedOpening(input,{...capture,sha256:'a'.repeat(64)}),/launch_opening_halt_capture_invalid/);
  assert.throws(()=>deriveLaunchSuspendedOpening(input,{...capture,url:'https://example.com/trades'}),/launch_opening_halt_capture_invalid/);
});

test('a later intraday resumption does not move the assumed purchase and full-day price conflicts are refused',()=>{
  const price={session:next.session,rawOpen:'110',open:'110',high:'112',low:'109',close:'111',
    priceRevision:policyRevision,basisRevision:policyRevision,availableAt:next.knownAt};
  assert.equal(deriveLaunchSuspendedOpening({...input,bars:[price]},rowCapture('1,5310,範例,1151113,080000,1151113,110000'))?.reason,'suspended');
  assert.throws(()=>deriveLaunchSuspendedOpening({...input,bars:[price]},rowCapture('1,5310,範例,1151113,080000,1151116,080000')),
    /launch_opening_halt_full_session_conflicts_with_price/);
});
test('ambiguous paired times are refused rather than promoting a halt candidate',()=>{
  const source='1,5310,範例,1151113,080000,1151116,080000\n2,5310,範例,1151113,083000,1151116,080000';
  assert.throws(()=>deriveLaunchSuspendedOpening(input,rowCapture(source)),/launch_opening_halt_interval_conflict/);
});

// Real TPEx tpex_spendi_history rows (8087, serials 365-366; 8426, serials 369-370), copied verbatim from
// the full 372-row response observed 2026-12-04T12:30:39Z (full-file sha256 38de1822...1b6; see
// docs/operations/2026-12-04/vnext/t09-tpex-opening-halt-real-control.json). Suspension and resumption
// arrive as separate rows. Only the price bar below is synthetic, and no ranking signal exists.
const tpexSource='https://www.tpex.org.tw/openapi/v1/tpex_spendi_history';
const tpexRow=(serial:string,code:string,name:string,from:string[],to:string[])=>({Date:'115',Serial:serial,
  SecuritiesCompanyCode:code,CompanyName:name,DateOfSuspendedTrading:from[0],TimeOfSuspendedTrading:from[1],
  DateOfResumedTrading:to[0],TimeOfResumedTrading:to[1]});
const tpexRows=[
  tpexRow('365','8087','麗升能源',['1151201','080000'],['','']),
  tpexRow('366','8087','麗升能源',['',''],['1151202','080000']),
  tpexRow('369','8426','紅木-KY',['1151112','080000'],['','']),
  tpexRow('370','8426','紅木-KY',['',''],['1151113','080000']),
];
const tpexCapture=(clocks={observedAt:'2026-12-04T12:30:39Z',recordedAt:'2026-12-04T12:30:40Z'})=>{
  const body=Buffer.from(JSON.stringify(tpexRows),'utf8');
  return {market:'TPEX' as const,url:tpexSource,sha256:createHash('sha256').update(body).digest('hex'),body,...clocks};
};
const tpexNext={session:'2026-12-01',openAt:'2026-12-01T01:00:00Z',closeAt:'2026-12-01T05:30:00Z',
  knownAt:'2026-12-01T07:00:00Z',status:'completed' as const};
const tpexInput:LaunchOutcomeInput={...input,asOf:'2026-12-04T12:31:00Z',
  signal:{...input.signal,market:'TPEX',symbol:'8087',session:'2026-11-30',cutoff:'2026-11-30T13:30:00Z'},sessions:[tpexNext]};

test('a real TPEx halt covering the 12/01 open is unfillable and the 12/02 resumption is never borrowed',()=>{
  const capture=tpexCapture();
  const opening=deriveLaunchSuspendedOpening(tpexInput,capture);
  assert.equal(opening?.reason,'suspended');
  assert.equal(opening?.session,'2026-12-01');
  assert.equal(opening?.rawOpen,null);
  const nextDayBar={session:'2026-12-02',rawOpen:'50',open:'50',high:'51',low:'49',close:'50',
    priceRevision:policyRevision,basisRevision:policyRevision,availableAt:'2026-12-02T07:00:00Z'};
  const dayAfter={session:'2026-12-02',openAt:'2026-12-02T01:00:00Z',closeAt:'2026-12-02T05:30:00Z',
    knownAt:'2026-12-02T07:00:00Z',status:'completed' as const};
  const result=evaluateLaunchOutcome({...tpexInput,sessions:[tpexNext,dayAfter],bars:[nextDayBar],opening});
  assert.equal(result.execution.status,'unfillable');
  assert.equal(result.execution.nextSession,'2026-12-01');
  assert.equal(result.execution.fill,null);
});

test('a real TPEx resumption at 08:00 is not a halt at the 09:00 open',()=>{
  const resumed={...tpexInput,signal:{...tpexInput.signal,symbol:'8426',session:'2026-11-12',cutoff:'2026-11-12T13:30:00Z'},
    sessions:[{...next}]};
  assert.equal(deriveLaunchSuspendedOpening(resumed,tpexCapture()),null);
  const haltedDay={...resumed,signal:{...resumed.signal,session:'2026-11-11',cutoff:'2026-11-11T13:30:00Z'},
    sessions:[{...next,session:'2026-11-12',openAt:'2026-11-12T01:00:00Z',closeAt:'2026-11-12T05:30:00Z',
    knownAt:'2026-11-12T07:00:00Z'}]};
  const opening=deriveLaunchSuspendedOpening(haltedDay,tpexCapture());
  assert.equal(evaluateLaunchOutcome({...haltedDay,opening}).execution.reason,'suspended');
});

test('the December capture cannot be replayed into the original close cutoff',()=>{
  const capture=tpexCapture();
  for(const asOf of ['2026-11-30T13:30:00Z','2026-12-01T05:30:00Z','2026-12-04T12:30:39Z']){
    assert.equal(deriveLaunchSuspendedOpening({...tpexInput,asOf},capture),null);
  }
  const opening=deriveLaunchSuspendedOpening({...tpexInput,asOf:capture.recordedAt},capture);
  assert.equal(opening?.reason,'suspended');
  assert.equal(opening.knownAt,capture.recordedAt);
  const atCutoff={...tpexInput,asOf:'2026-11-30T13:30:00Z',sessions:[{...tpexNext,knownAt:'2026-11-30T10:00:00Z',status:'scheduled' as const}]};
  const beforeOpening=evaluateLaunchOutcome({...atCutoff,opening:deriveLaunchSuspendedOpening(atCutoff,capture)});
  assert.equal(beforeOpening.execution.status,'pending');
  assert.equal(beforeOpening.execution.openingRevision,null);
  const afterClose={...tpexInput,asOf:tpexNext.knownAt};
  const beforeCapture=evaluateLaunchOutcome({...afterClose,opening:deriveLaunchSuspendedOpening(afterClose,capture)});
  assert.equal(beforeCapture.execution.status,'opening_evidence_gap');
  assert.equal(beforeCapture.execution.openingRevision,null);
  assert.equal(deriveLaunchSuspendedOpening(tpexInput,{...capture,market:'TWSE'}),null);
});
