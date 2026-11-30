// Portable syntax checks and browser-independent regression suites.
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
let failures=0,suites=0;
for(const name of fs.readdirSync(path.join(root,'dist')).filter(name=>name.endsWith('.js'))){
 const result=spawnSync(process.execPath,['--check',path.join(root,'dist',name)],{stdio:'inherit'});
 if(result.status!==0)failures++;
}
for(const name of fs.readdirSync(__dirname).filter(name=>/^test-.*\.cjs$/.test(name)&&name!=='test-remote-ui.cjs').sort()){
 suites++;
 const result=spawnSync(process.execPath,[path.join(__dirname,name)],{cwd:root,stdio:'inherit'});
 if(result.status!==0)failures++;
}
console.log(`${suites} regression suites; ${failures} failures`);
process.exitCode=failures?1:0;
