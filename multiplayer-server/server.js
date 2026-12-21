import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';

const port = process.env.PORT || 3000;
const rooms = new Map();
const colors = ['#f66','#f96','#fe6','#7d7','#4dd','#5af','#a7f','#e7c','#f88','#8df','#fc8','#b8f'];
const makeRoom = () => ({ players: new Map(), code: crypto.randomBytes(3).toString('hex').toUpperCase() });
const server = http.createServer((req,res)=>{res.writeHead(200,{'content-type':'text/plain'});res.end('Color Block Squad multiplayer server');});
const wss = new WebSocketServer({ server });
wss.on('connection', ws => {
  let room, player;
  ws.on('message', raw => {
    let data; try { data = JSON.parse(raw); } catch { return; }
    if (data.type === 'create') {
      room = makeRoom(); rooms.set(room.code, room);
      player = addPlayer(room, ws, data.name); send(ws,{type:'joined',code:room.code,id:player.id,players:list(room)}); broadcast(room);
    } else if (data.type === 'join') {
      room = rooms.get(String(data.code || '').toUpperCase());
      if (!room) return send(ws,{type:'error',message:'找不到房間'});
      player = addPlayer(room, ws, data.name); send(ws,{type:'joined',code:room.code,id:player.id,players:list(room)}); broadcast(room);
    } else if (data.type === 'input' && player) { player.input = data.input || {}; }
  });
  ws.on('close',()=>{if(room&&player){room.players.delete(player.id);broadcast(room);if(!room.players.size)rooms.delete(room.code);}});
});
function addPlayer(room,ws,name){const p={id:crypto.randomUUID(),name:String(name||'玩家').slice(0,12),x:50+room.players.size*38,y:430,vy:0,color:colors[room.players.size%colors.length],input:{}};p.ws=ws;room.players.set(p.id,p);return p;}
function list(room){return [...room.players.values()].map(({ws,input,...p})=>p);}
function send(ws,data){if(ws.readyState===1)ws.send(JSON.stringify(data));}
function broadcast(room){const state={type:'state',players:list(room)};for(const p of room.players.values())send(p.ws,state);}
setInterval(()=>{for(const room of rooms.values()){for(const p of room.players.values()){p.x+=p.input.r?3:p.input.l?-3:0;p.vy+=.4;p.y+=p.vy;if(p.y>452){p.y=452;p.vy=0}if(p.input.j&&p.y===452)p.vy=-10;p.input.j=false}broadcast(room)}},30);
server.listen(port,()=>console.log(`listening on ${port}`));
