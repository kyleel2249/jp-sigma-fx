import test from 'node:test';
import assert from 'node:assert/strict';
import {isAllCaps,sentenceCase,titleCase} from './text';
test('title case keeps acronyms and small words',()=>{
  assert.equal(titleCase('PLACE DEMO ORDER'),'Place DEMO Order');
  assert.equal(titleCase('API KEYS & INTEGRATIONS'),'API Keys & Integrations');
  assert.equal(titleCase('STRATEGY BACKTEST'),'Strategy Backtest');
  assert.equal(titleCase('PERFORMANCE'),'Performance');
  assert.equal(titleCase('BOT & PROTECTION STATUS'),'Bot & Protection Status');
  assert.equal(titleCase('RUN OF THE MILL'),'Run of the Mill');
  assert.equal(titleCase('OPEN MARKETS & MANAGE WATCHLIST  →'),'Open Markets & Manage Watchlist  →');
});
test('mixed-case text is untouched',()=>{
  assert.equal(titleCase('Account Overview'),'Account Overview');
  assert.equal(titleCase('Resend email'),'Resend email');
  assert.equal(sentenceCase("Today's net P&L"),"Today's net P&L");
});
test('sentence case',()=>{
  assert.equal(sentenceCase('WIN RATE'),'Win rate');
  assert.equal(sentenceCase('PROFIT FACTOR'),'Profit factor');
  assert.equal(sentenceCase('MAX DRAWDOWN'),'Max drawdown');
  assert.equal(sentenceCase('AVG R'),'Avg R');
});
test('detection',()=>{assert.equal(isAllCaps('ABC 1'),true);assert.equal(isAllCaps('Abc'),false);assert.equal(isAllCaps('123'),false)});
