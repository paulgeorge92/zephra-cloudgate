/* eslint-disable @typescript-eslint/no-unused-vars -- Shared globals consumed by prototype.js. */
/* Synthetic references stand in for Application, User and verified provider metadata. */
const refs = {
 users: [{id:'u1',email:'alex@example.test',name:'Alex'},{id:'u2',email:'sam@example.test',name:'Sam'},{id:'u3',email:'jordan@example.test',name:'Jordan'},{id:'u4',email:'casey@example.test',name:''},{id:'u5',email:'taylor@example.test',name:'Taylor'}],
 devices: [{id:'d1',name:'Alex’s laptop',os:'Windows',user:'u1'},{id:'d2',name:'Alex’s phone',os:'Android',user:'u1'},{id:'d3',name:'Sam’s tablet',os:'iOS',user:'u2'},{id:'d4',name:'Sam’s laptop',os:'Windows',user:'u2'},{id:'d5',name:'Jordan’s phone',os:'Android',user:'u3'},{id:'d6',name:'Living room tablet',os:'Android',user:'u3'},{id:'d7',name:'Casey’s phone',os:'iOS',user:'u4'},{id:'d8',name:'Taylor’s laptop',os:'Windows',user:'u5'}],
 applications: [{id:'s1',name:'Home Media',logoUrl:null,host:'media.example.test',origin:'192.0.2.10:8096'},{id:'s2',name:'Photo Library',logoUrl:null,host:'photos.example.test',origin:'192.0.2.11:2283'},{id:'s3',name:'Family Files',logoUrl:null,host:'files.example.test',origin:'192.0.2.12:443'},{id:'s4',name:'Home Console',logoUrl:null,host:'console.example.test',origin:'192.0.2.13:3000'}],
 apps: Array.from({length:16},(_,i)=>({id:'a'+i,name:['Video streaming','Messaging','Music streaming','Cloud documents','Social network','Software updates','Search','Online shopping','Maps','News','Email','Video meetings','Gaming','Learning','Weather','Cloud backup'][i],host:`${['video','chat','music','docs','social','updates','search','store','maps','news','mail','meet','games','learn','weather','backup'][i]}.example.test`,category:['Entertainment','Communication','Entertainment','Productivity','Social','Technology','Technology','Shopping','Travel','News','Communication','Communication','Entertainment','Education','Reference','Technology'][i]})),
 policies:[{id:'p1',name:'Block advertising',category:'Advertising',enabled:true},{id:'p2',name:'Threat protection',category:'Security threats',enabled:true},{id:'p3',name:'Content restriction',category:'Content filtering',enabled:true},{id:'p4',name:'Default allow',category:'General',enabled:true},{id:'p5',name:'Legacy restriction',category:'Content filtering',enabled:false}],
};
const DAY=86400000, HOUR=3600000, END=Date.parse('2026-12-17T00:00:00+05:30');
const buckets=['services','internet','private','ambiguous','unclassified'];
const bucketLabels={services:'Configured services',internet:'Other internet',private:'Other private',ambiguous:'Ambiguous',unclassified:'Unclassified'};
const sessions=[], events=[];
let seed=91; function random(n){seed=(Math.imul(seed,1664525)+1013904223)>>>0;return Math.floor(seed/4294967296*n)}
for(let d=365;d>0;d--){for(let i=0;i<48;i++){
 const time=END-d*DAY+random(24)*HOUR+random(3600)*1000;
 const device=refs.devices[random(7)], user=refs.users.find(x=>x.id===device.user);
 const roll=random(100), bucket=roll<29?'services':roll<85?'internet':roll<91?'private':roll<95?'ambiguous':'unclassified';
 const service=bucket==='services'?refs.applications[random(refs.applications.length)]:null;
 const app=bucket==='internet'?refs.apps[random(refs.apps.length)]:null;
 const historical=bucket==='unclassified'&&d>30&&random(2)===0;
 const host=service?.host||app?.host||(historical?refs.applications[0].host:bucket==='private'?'192.0.2.90':'unresolved.example.test');
 const row={id:`f${d}-${i}`,time,user:random(24)===0?'unknown':user.id,device:random(35)===0?'unknown':device.id,email:user.email,bucket,service:service?.id||null,app:app?.id||null,host,route:bucket==='private'||(service&&random(2)===0)?'Private':random(12)===0?'Unknown':'Internet',download:(random(90)+8)*1000000,upload:(random(14)+1)*1000000,reason:random(24)===0?'TCP timeout':'Normal close',latency:random(95)+8,duration:random(1800)+10,evidence:historical?'Current configuration only — historical attribution unknown':service?'Verified mapping at session time':bucket==='ambiguous'?'Conflicting destination evidence':'No verified service match'};
 if(row.user==='unknown')row.email=null; sessions.push(row);
 for(const source of ['dns','network','http']){const n=source==='dns'?4+random(17):source==='http'?1+random(5):1+random(3);for(let j=0;j<n;j++){
 const blocked=random(100)<(source==='dns'?10:source==='network'?4:3),policy=blocked?refs.policies[random(3)]:refs.policies[3];
 events.push({id:`${row.id}-${source}-${j}`,sessionId:source==='dns'?null:row.id,time:row.time-j*1000,user:row.user,device:row.device,email:row.email,source,host,service:row.service,app:row.app,bucket,category:blocked?policy.category:app?.category||'General',policy:policy.id,action:blocked?'Block':source==='http'&&random(5)===0?'Bypass':'Allow',rcode:source==='dns'?(blocked?'REFUSED':random(20)===0?'NXDOMAIN':'NOERROR'):null,status:source==='http'?(blocked?'403':random(20)===0?'502':'200'):null,latency:random(70)+5,cache:random(3)!==0,protocol:source==='network'?'TCP':'HTTPS'});
 }}
}}
const labels={user:id=>{if(id==='unknown')return 'Unknown user';const row=refs.users.find(x=>x.id===id);return row?.name.trim()||row?.email||id},device:id=>refs.devices.find(x=>x.id===id)?.name||'Unknown device',service:id=>refs.applications.find(x=>x.id===id)?.name||'Unclassified',app:id=>refs.apps.find(x=>x.id===id)?.name||'Unclassified',policy:id=>refs.policies.find(x=>x.id===id)?.name||id};


