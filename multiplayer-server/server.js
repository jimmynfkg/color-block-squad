import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';

const port=process.env.PORT||3000, rooms=new Map();
const colors=['#f66','#f96','#fe6','#7d7','#4dd','#5af','#a7f','#e7c','#f88','#8df','#fc8','#b8f'];
function makeLevel(max){const scale=Math.max(1,Math.ceil(max/4)), ground=[];let x=0;for(let i=0;i<10+scale*2;i++){const width=320+Math.floor(Math.random()*180),gap=90+scale*55+Math.floor(Math.random()*90);ground.push({x,w:width});x+=width+gap}return {ground,goal:x-80,length:x+300,scale}}
function onGround(room,x){return room.level.ground.some(g=>x+28>g.x&&x<g.x+g.w)}
const httpServer=http.createServer((req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,rooms:rooms.size}))});
const wss=new WebSocketServer({server:httpServer});
function send(ws,data){if(ws.readyState===1)ws.send(JSON.stringify(data))}
function state(room){return [...room.players.values()].map(p=>({id:p.id,name:p.name,x:p.x,y:p.y,color:p.color,finished:p.finished,stackedOn:p.stackedOn,ropeTo:p.ropeTo}))}
function broadcast(room){const data={type:'state',players:state(room),level:room.level,failed:room.failed,completed:room.completed,required:room.required};for(const p of room.players.values())send(p.ws,data)}
function add(room,ws,name){const i=room.players.size;const p={id:crypto.randomUUID(),name:String(name||'玩家').slice(0,12),x:45+i*34,y:452,spawnX:45+i*34,vy:0,color:colors[i%colors.length],input:{},finished:false,stackedOn:null,ropeTo:null,ws};room.players.set(p.id,p);return p}
wss.on('connection',ws=>{let room,p;ws.on('message',raw=>{let d;try{d=JSON.parse(raw)}catch{return}
 if(d.type==='create'){const max=Math.max(2,Math.min(32,Number(d.maxPlayers)||4));room={code:crypto.randomBytes(3).toString('hex').toUpperCase(),maxPlayers:max,required:2,players:new Map(),level:makeLevel(max),failed:false,completed:false};rooms.set(room.code,room);p=add(room,ws,d.name);p.host=true;send(ws,{type:'joined',code:room.code,id:p.id,host:true,maxPlayers:max});broadcast(room)}
 else if(d.type==='join'){room=rooms.get(String(d.code||'').toUpperCase());if(!room)return send(ws,{type:'error',message:'找不到房間'});if(room.players.size>=room.maxPlayers)return send(ws,{type:'error',message:'房間已滿'});p=add(room,ws,d.name);send(ws,{type:'joined',code:room.code,id:p.id,host:false,maxPlayers:room.maxPlayers});broadcast(room)}
 else if(d.type==='input'&&p&&!room.failed&&!room.completed)p.input=d.input||{}});
 ws.on('close',()=>{if(room&&p){room.players.delete(p.id);if(!room.players.size)rooms.delete(room.code);else broadcast(room)}})});
setInterval(()=>{for(const room of rooms.values()){if(room.failed||room.completed){broadcast(room);continue}
 const list=[...room.players.values()];
 for(const p of list){const i=p.input||{};const speed=3;p.x+=i.r?speed:i.l?-speed:0;if(i.j&&p.y>=452)p.vy=-10;p.vy+=.4;p.y+=p.vy;
  p.stackedOn=null;p.ropeTo=null;
  for(const base of list){if(base!==p&&Math.abs(p.x-base.x)<24&&p.y+28<=base.y+8&&p.y+28+p.vy>=base.y){p.x=base.x;p.y=base.y-28;p.vy=0;p.stackedOn=base.id;break}}
  if(p.input.rope){const target=list.find(q=>q!==p&&Math.abs(q.x-p.x)<500);if(target)p.ropeTo=target.id}
  if(p.ropeTo){const target=room.players.get(p.ropeTo);if(target){target.x+=(p.x-target.x)*.08;target.y+=(p.y-target.y)*.02}}
  if(p.y>=452&&onGround(room,p.x)){p.y=452;p.vy=0}
  if(p.y>620){room.failed=true;room.failedAt=Date.now()}
  if(p.x>=room.level.goal)p.finished=true
 }
 if(room.failed&&Date.now()-room.failedAt>1500){room.failed=false;for(const p of room.players.values()){p.x=p.spawnX;p.y=452;p.vy=0;p.finished=false;p.input={}}}
 room.completed=room.players.size>=room.required&&[...room.players.values()].every(p=>p.finished);broadcast(room)}},30);
httpServer.listen(port,()=>console.log('listening on '+port));


