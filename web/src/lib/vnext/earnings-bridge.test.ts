import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateEarningsBridge,reconcileReportedQuarterEps,type EarningsBridgeInput,type EarningsBridgeOperand,type ReportedQuarterEpsReconciliationInput } from './earnings-bridge.ts';

const scope={symbol:'2454',periodStart:'2027-01-01',periodEnd:'2027-12-31'};
const cutoff='2026-11-18T13:30:00Z';
const row=(value:number,unit:EarningsBridgeOperand['unit']='TWD',shareBasis?:EarningsBridgeOperand['shareBasis']):EarningsBridgeOperand=>({
  ...scope,value,unit,basis:'model_assumption',knownAt:'2026-11-18T05:00:00Z',
  sourceRef:'controlled-scenario-input',sourceSha256:'a'.repeat(64),...(shareBasis?{shareBasis}:{}),
});
function model():EarningsBridgeInput {
  return {...scope,periodKind:'next_four_quarters',classification:'modeled_scenario',shareBasis:'diluted',cutoff,operands:{
    operatingIncome:row(1000),netNonoperatingIncome:row(-20),incomeTaxExpense:row(180),noncontrollingIncome:row(30),
    ordinaryNumeratorAdjustment:row(10,'TWD','diluted'),weightedAverageShares:row(120,'shares','diluted'),peMultiple:row(150000,'multiple_x10000'),
  }};
}

test('the bridge keeps each signed accounting stage and prices from the exact denominator',()=>{
  const input=model();
  const output=calculateEarningsBridge(input);
  assert.equal(output.pretaxIncomeTwd,'980');
  assert.equal(output.netIncomeTwd,'800');
  assert.equal(output.parentIncomeTwd,'770');
  assert.deepEqual(output.eps,{numeratorTwd:'780',denominatorShares:'120',amount:'6.500000',roundedToCents:'6.50'});
  assert.deepEqual(output.valuation,{peMultiple:'15.0000',targetPriceTwd:'97.50'});
  assert.deepEqual(output.missing,[]);
  assert.equal(output.receipts.noncontrollingIncome?.value,30);
  assert.equal(output.receipts.weightedAverageShares?.shareBasis,'diluted');
  input.operands.ordinaryNumeratorAdjustment=row(0,'TWD','diluted');
  input.operands.weightedAverageShares=row(333,'shares','diluted');
  const exact=calculateEarningsBridge(input);
  assert.equal(exact.eps?.amount,'2.312312');
  assert.equal(exact.valuation?.targetPriceTwd,'34.68');
});

test('missing assumptions preserve downstream nulls while an explicit zero remains known',()=>{
  const input=model();
  input.operands.netNonoperatingIncome=row(0);
  input.operands.incomeTaxExpense=null;
  const output=calculateEarningsBridge(input);
  assert.equal(output.pretaxIncomeTwd,'1000');
  assert.equal(output.netIncomeTwd,null);
  assert.equal(output.parentIncomeTwd,null);
  assert.equal(output.eps,null);
  assert.equal(output.valuation,null);
  assert.equal(output.valuationGap,'earnings_incomplete');
  assert.deepEqual(output.missing,['incomeTaxExpense']);
  assert.equal(output.receipts.netNonoperatingIncome?.value,0);
});

test('nonpositive EPS is preserved and can never receive a price',()=>{
  for (const op of [-500,220]) {
    const input=model();
    input.operands.operatingIncome=row(op);
    const output=calculateEarningsBridge(input);
    assert.ok(Number(output.eps?.amount)<=0);
    assert.equal(output.valuation,null);
    assert.equal(output.valuationGap,'nonpositive_eps');
  }
});

test('one quarter remains one quarter and is never annualized for a P/E price',()=>{
  const input=model();
  input.periodKind='fiscal_quarter';
  input.periodEnd='2027-03-31';
  for (const operand of Object.values(input.operands)) if(operand)operand.periodEnd=input.periodEnd;
  const output=calculateEarningsBridge(input);
  assert.equal(output.eps?.amount,'6.500000');
  assert.equal(output.valuation,null);
  assert.equal(output.valuationGap,'annual_earnings_period_required');
});

test('other issuer, period, unit, share basis, future receipt or missing identity is rejected',()=>{
  for(const patch of [{symbol:'2330'},{periodEnd:'2027-03-31'},{unit:'TWD'},{shareBasis:'basic'},
    {knownAt:'2026-11-18T13:30:00.000001Z'},{sourceSha256:'unknown'},{sourceRef:'\n'},{value:0},{basis:'reported'}]){
    const input=model();
    Object.assign(input.operands.weightedAverageShares!,patch);
    assert.throws(()=>calculateEarningsBridge(input),/operand_invalid:weightedAverageShares/u);
  }
  assert.throws(()=>calculateEarningsBridge({...model(),periodEnd:'2027-06-30'}),/scope_invalid/u);
});

test('reported quarterly reconciliation retains basis and refuses model inputs or a forward period',()=>{
  const input=model();
  input.classification='reported_reconciliation';
  input.periodKind='fiscal_quarter';
  input.periodStart='2026-07-01';
  input.periodEnd='2026-09-30';
  delete input.operands.peMultiple;
  for (const operand of Object.values(input.operands)) if(operand)Object.assign(operand,{
    periodStart:input.periodStart,periodEnd:input.periodEnd,basis:'reported'});
  const output=calculateEarningsBridge(input);
  assert.equal(output.eps?.roundedToCents,'6.50');
  assert.equal(output.valuationGap,'reported_period_only');
  Object.assign(input.operands.netNonoperatingIncome!,{basis:'model_assumption'});
  assert.throws(()=>calculateEarningsBridge(input),/operand_invalid:netNonoperatingIncome/u);
  assert.throws(()=>calculateEarningsBridge({...input,periodKind:'next_four_quarters',periodStart:'2025-10-01'}),/reported_scope_invalid/u);
});

// Real MediaTek (2454) 2026 Q3 consolidated report, income statement p.6 and EPS note p.60.
const q3={symbol:'2454',periodStart:'2026-07-01',periodEnd:'2026-09-30'};
const q3Row=(value:number,unit:EarningsBridgeOperand['unit']='TWD',shareBasis?:EarningsBridgeOperand['shareBasis']):EarningsBridgeOperand=>({
  ...q3,value,unit,basis:'reported',knownAt:'2026-10-30T08:00:00Z',
  sourceRef:'MediaTek Q3 Consolidated Report p.6,p.60',
  sourceSha256:'070aad29b8624a0c0c746429bdccffde4228e27805e4b578080758255676adab',...(shareBasis?{shareBasis}:{}),
});
function reconciliation():ReportedQuarterEpsReconciliationInput {
  return {...q3,cutoff:'2026-11-18T10:40:21Z',
    shared:{operatingIncome:q3Row(27102213000),netNonoperatingIncome:q3Row(6470787000),
      incomeTaxExpense:q3Row(5374218000),noncontrollingIncome:q3Row(316433000)},
    basic:{ordinaryNumeratorAdjustment:q3Row(0,'TWD','basic'),weightedAverageShares:q3Row(1593616364,'shares','basic')},
    diluted:{ordinaryNumeratorAdjustment:q3Row(0,'TWD','diluted'),weightedAverageShares:q3Row(1596282109,'shares','diluted')},
    reportedBasicEps:'17.50',reportedDilutedEps:'17.47'};
}

test('one official quarter reproduces both reported EPS from its own basic and diluted denominators',()=>{
  const output=reconcileReportedQuarterEps(reconciliation());
  assert.equal(output.status,'matched');
  assert.deepEqual(output.basic,{reportedEps:'17.50',recomputedEps:'17.50',exactEps:'17.496274',
    numeratorTwd:'27882349000',denominatorShares:'1593616364',matches:true});
  assert.deepEqual(output.diluted,{reportedEps:'17.47',recomputedEps:'17.47',exactEps:'17.467056',
    numeratorTwd:'27882349000',denominatorShares:'1596282109',matches:true});
  assert.deepEqual(output.missing,[]);
});

test('swapping the denominators, a wrong printed EPS, or a missing operand never reports a match',()=>{
  const swapped=reconciliation();
  swapped.basic.weightedAverageShares=q3Row(1596282109,'shares','basic');
  swapped.diluted.weightedAverageShares=q3Row(1593616364,'shares','diluted');
  const swap=reconcileReportedQuarterEps(swapped);
  assert.equal(swap.status,'mismatch');
  assert.equal(swap.basic.recomputedEps,'17.47');
  assert.equal(swap.diluted.recomputedEps,'17.50');

  const half=reconcileReportedQuarterEps({...reconciliation(),reportedDilutedEps:'17.50'});
  assert.equal(half.status,'mismatch');
  assert.equal(half.basic.matches,true);
  assert.equal(half.diluted.matches,false);

  const gap=reconciliation();
  gap.shared.incomeTaxExpense=null;
  const incomplete=reconcileReportedQuarterEps(gap);
  assert.equal(incomplete.status,'incomplete');
  assert.equal(incomplete.basic.recomputedEps,null);
  assert.deepEqual(incomplete.missing,['incomeTaxExpense']);
});

test('wrong share basis, wrong period, cumulative scope and unrounded printed EPS are rejected',()=>{
  const wrongBasis=reconciliation();
  wrongBasis.diluted.weightedAverageShares=q3Row(1596282109,'shares','basic');
  assert.throws(()=>reconcileReportedQuarterEps(wrongBasis),/operand_invalid:weightedAverageShares/u);
  const wrongPeriod=reconciliation();
  wrongPeriod.shared.operatingIncome=Object.assign(q3Row(27102213000),{periodStart:'2026-01-01'});
  assert.throws(()=>reconcileReportedQuarterEps(wrongPeriod),/operand_invalid:operatingIncome/u);
  assert.throws(()=>reconcileReportedQuarterEps({...reconciliation(),periodStart:'2026-01-01'}),/scope_invalid/u);
  assert.throws(()=>reconcileReportedQuarterEps({...reconciliation(),reportedBasicEps:'17.5'}),/reconciliation_input_invalid/u);
  assert.throws(()=>reconcileReportedQuarterEps({...reconciliation(),cutoff:'2026-09-30T00:00:00Z'}),/reported_scope_invalid/u);
});
