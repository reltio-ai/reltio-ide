const fs=require('fs');const t=fs.readFileSync('coverage/lcov.info','utf8').split('end_of_record');
for(const r of t){const m=r.match(/SF:(.*)/);if(!m)continue;const sf=m[1].replace(/\\/g,'/');if(!process.argv.slice(2).some(w=>sf.endsWith(w)))continue;
 const un=[...r.matchAll(/^DA:(\d+),0$/gm)].map(x=>+x[1]);const rng=[];for(const n of un){const l=rng[rng.length-1];if(l&&n===l[1]+1)l[1]=n;else rng.push([n,n]);}
 console.log(sf.split('/')[sf.split('/').length-1],un.length,rng.map(x=>x[0]===x[1]?x[0]:x[0]+'-'+x[1]).join(','));}
