const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../running-data.js');

const tcx = (points, prefix = '') => {
  const n = name => prefix + name;
  return `<${n('TrainingCenterDatabase')} xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:t="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><${n('Activities')}><${n('Activity')} Sport="Running"><${n('Id')}>2026-01-01T12:00:00Z</${n('Id')}><${n('Lap')}><${n('Track')}>${points.map(p=>`<${n('Trackpoint')}><${n('Time')}>2026-01-01T12:00:${String(p.t).padStart(2,'0')}Z</${n('Time')}><${n('Position')}><${n('LatitudeDegrees')}>40.12345</${n('LatitudeDegrees')}><${n('LongitudeDegrees')}>-80.54321</${n('LongitudeDegrees')}></${n('Position')}>${p.d===undefined?'':`<${n('DistanceMeters')}>${p.d}</${n('DistanceMeters')}>`}${p.alt===undefined?'':`<${n('AltitudeMeters')}>${p.alt}</${n('AltitudeMeters')}>`}${p.hr===undefined?'':`<${n('HeartRateBpm')}><${n('Value')}>${p.hr}</${n('Value')}></${n('HeartRateBpm')}>`}</${n('Trackpoint')}>`).join('')}</${n('Track')}></${n('Lap')}></${n('Activity')}></${n('Activities')}></${n('TrainingCenterDatabase')}>`;
};
test('TCX parsing handles namespace prefixes, offsets, zero altitude and strips coordinates',()=>{
  const run=D.parseTcx(tcx([{t:2,d:0,alt:0,hr:100},{t:3,d:2,alt:1,hr:101},{t:4,d:4,alt:2,hr:102}],'t:'));
  assert.equal(run.samples.length,3);assert.equal(run.samples[0].alt,0);assert.equal(run.samples[0].t,2);
  assert.equal(run.distance,4);assert.equal(run.elapsed,4);
  assert(!JSON.stringify(run).includes('Latitude'));assert(!JSON.stringify(run).includes('40.12345'));
});
test('Google summaries stay authoritative over TCX-derived distance and averages',()=>{
  const meta=D.summary({name:'users/me/dataTypes/exercise/dataPoints/123',exercise:{exerciseType:'RUNNING',displayName:'Test run',interval:{startTime:'2026-01-01T12:00:00Z',endTime:'2026-01-01T12:00:40Z',startUtcOffset:'-21600s'},activeDuration:'38s',metricsSummary:{distanceMillimeters:100000,averagePaceSecondsPerMeter:.38,elevationGainMillimeters:5000,averageHeartRateBeatsPerMinute:'140'}}});
  const run=D.parseTcx(tcx([{t:2,d:0,hr:100},{t:3,d:2,hr:101}]),meta);
  assert.equal(run.distance,100);assert.equal(run.averageHr,140);assert.equal(run.climb,5);assert.equal(run.active,38);assert.equal(run.civilDate,'2026-01-01');
  assert.equal(D.summary({name:'bad',exercise:{exerciseType:'RUNNING'}}),null);
});
test('slider interpolation uses real readings and does not bridge long gaps',()=>{
  const run={elapsed:40,samples:[{t:2,d:0,hr:100,alt:0},{t:3,d:2,hr:102,alt:1},{t:4,d:4,hr:104,alt:2},{t:30,d:50,hr:150,alt:9},{t:31,d:52,hr:152,alt:10}]};
  const p=D.prepare(run);
  assert.equal(p.read(0).hr,null);assert.equal(p.read(2.5).hr,101);assert.equal(p.read(15).hr,null);assert.equal(p.read(15).pace,null);assert.equal(p.read(40).hr,null);
  assert.equal(p.read(3).elevation,1/.3048);
});
test('stops, missing sensors and distance resets are handled without infinities on chart data',()=>{
  const stopped=D.prepare({elapsed:5,samples:[{t:0,d:0,hr:null,alt:null},{t:5,d:0,hr:null,alt:null}]});
  assert.equal(stopped.read(2).pace,Infinity);assert.equal(D.formatPace(stopped.read(2).pace),'Stopped');assert.equal(stopped.hasHr,false);
  const reset=D.prepare({elapsed:4,samples:[{t:0,d:100},{t:2,d:105},{t:4,d:0}]});assert.equal(reset.read(2).pace,null);
});
test('duplicates sort and deduplicate; invalid, incomplete and entity-containing XML is rejected',()=>{
  const run=D.parseTcx(tcx([{t:3,d:3},{t:2,d:2},{t:2,d:2},{t:4,d:4}]));assert.equal(run.samples.length,3);
  assert.throws(()=>D.parseTcx('<TrainingCenterDatabase>'),/complete TCX/);
  assert.throws(()=>D.parseTcx('<!DOCTYPE x><TrainingCenterDatabase></TrainingCenterDatabase>'),/entity/);
  assert.throws(()=>D.parseTcx('<TrainingCenterDatabase></TrainingCenterDatabase>'),/trackpoints/);
});
