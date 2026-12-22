import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
const port=process.env.PORT||3000,rooms=new Map();
const modes=['co-op','race','survival','hide-seek','flag','zone','coins','escort','vanishing-floor','random-cave','obstacle','low-gravity','speed','tether','host-traps','random-rules','custom'];
const GOAL_X=3500,MIN_COOP_PLAYERS=2;
const colors=['#f66','#f96','#fe6','#7d7','#4dd','#5af','#a7f','#e7c','#f88','#8df','#fc8','#b8f'];
const ground=[{x:0,w:420},{x:500,w:360},{x:930,w:260},{x:1280,w:480},{x:1870,w:300},{x:2280,w:420},{x:2790,w:260},{x:3200,w:400}];
function onGround(x){return ground.some(g=>x+28>g.x&&x<g.x+g.w)}
const httpServer=http.createServer((q,r)=>{r.writeHead(200,{'content-type':'application/json'});r.end(JSON.stringify({ok:true,rooms:rooms.size}));});
const wss=new WebSocketServer({server:httpServer});
function send(ws,x){if(ws.readyState===1)ws.send(JSON.stringify(x))}function visible(room){return [...room.players.values()].map(p=>({id:p.id,name:p.name,x:p.x,y:p.y,color:p.color,score:p.score,alive:p.alive,finished:p.finished}))}function broadcast(room){const state={type:'state',mode:room.mode,settings:room.settings,players:visible(room),time:room.time,completed:!!room.completed,failed:!!room.failed,minPlayers:MIN_COOP_PLAYERS};for(const p of room.players.values())send(p.ws,state)}
function add(room,ws,name){const p={id:crypto.randomUUID(),name:String(name||'玩家').slice(0,12),x:50+room.players.size*38,spawnX:50+room.players.size*38,y:452,vy:0,color:colors[room.players.size%colors.length],input:{},score:0,alive:true,finished:false,ws};room.players.set(p.id,p);return p}
wss.on('connection',ws=>{let room,p;ws.on('message',raw=>{let d;try{d=JSON.parse(raw)}catch{return}if(d.type==='create'){room={code:crypto.randomBytes(3).toString('hex').toUpperCase(),mode:modes.includes(d.mode)?d.mode:'co-op',settings:d.settings||{},players:new Map(),time:0,failed:false,failedAt:0};rooms.set(room.code,room);p=add(room,ws,d.name);p.host=true;send(ws,{type:'joined',code:room.code,id:p.id,host:true,modes});broadcast(room)}else if(d.type==='join'){room=rooms.get(String(d.code||'').toUpperCase());if(!room)return send(ws,{type:'error',message:'找不到房間'});p=add(room,ws,d.name);send(ws,{type:'joined',code:room.code,id:p.id,host:false,modes});broadcast(room)}else if(d.type==='input'&&p){p.input=d.input||{}}else if(d.type==='settings'&&p?.host){room.mode=modes.includes(d.mode)?d.mode:room.mode;room.settings=d.settings||{};broadcast(room)}});ws.on('close',()=>{if(room&&p){room.players.delete(p.id);if(!room.players.size)rooms.delete(room.code);else broadcast(room)}})});
setInterval(()=>{for(const room of rooms.values()){room.time++;if(room.failed&&Date.now()-room.failedAt>1400){room.failed=false;room.completed=false;for(const p of room.players.values()){p.x=p.spawnX;p.y=452;p.vy=0;p.finished=false;p.input={}}}for(const p of room.players.values()){const i=p.input||{};if(!p.alive)continue;const speed=room.mode==='speed'?5:3;p.x+=i.r?speed:i.l?-speed:0;if(i.j&&p.y>=452)p.vy=room.mode==='low-gravity'?-7:-10;p.vy+=(room.mode==='low-gravity'?.2:.4);p.y+=p.vy;if(p.y>=452&&onGround(p.x)){p.y=452;p.vy=0}if(p.y>620&&!room.failed){room.failed=true;room.failedAt=Date.now()}if(p.x>=GOAL_X)p.finished=true;if(room.mode==='coins'&&p.x>room.time%3500)p.score++}broadcast(room)}},30);httpServer.listen(port,()=>console.log('listening on '+port));












