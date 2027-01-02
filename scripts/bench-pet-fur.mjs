// Windows, repo root, after building both engine targets.
// Reuse the fixed, manually masked originals. No fixtures are downloaded.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const pets=['pug','cat','poodle'];
assert.ok(process.argv[2],'Specify a new output directory');
const out=resolve(process.argv[2]);
const old=resolve('local-samples/fur-20270101');
mkdirSync(out);
const run=(...args)=>execFileSync(process.execPath,args,{stdio:'inherit',windowsHide:true});
for (const pet of pets) {
  const {guided}=JSON.parse(readFileSync(join(old,pet+'-final.json'),'utf8'));
  // Annotations for the three test photos only. The first two protected
  // circles were eyes and the third a nose. Keep mouth protection intact.
  for (const [i,s] of guided.strokes.entries()) {
    if (i<3) {
      assert.equal(s.tool,'protect');
      s.tool=i===2?'nose':'eye';
    }
    if (s.tool==='guide') s.tool='growth';
  }
  const nose=guided.strokes[2];
  if (pet==='pug') { nose.radius=64/479; nose.points=[{x:224/628,y:250/479}]; }
  if (pet==='cat') { nose.radius=11.5/867; nose.points=[{x:289/1156,y:493/867}]; }
  const config=join(out,pet+'.json');
  writeFileSync(config,JSON.stringify({guided},null,2));
  run('scripts/bench-photo.mjs',join(old,pet+'.png'),join(out,pet),config,'--variants-only');
}
run('scripts/render-pet-fur.mjs',...pets.map(p=>join(out,p,'guided')));
run('scripts/verify-pet-fur.mjs',out);
