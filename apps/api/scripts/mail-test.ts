import { createServer } from 'http';
import { SMTPServer } from 'smtp-server';

type Message={id:number;receivedAt:string;from:string;to:string[];raw:string};
const messages:Message[]=[];
const smtp=new SMTPServer({authOptional:true,disabledCommands:['AUTH','STARTTLS'],onData(stream,session,callback){const chunks:Buffer[]=[];stream.on('data',(chunk:Buffer)=>{chunks.push(chunk);if(Buffer.concat(chunks).length>1_000_000)stream.destroy(new Error('Message too large'))});stream.on('end',()=>{messages.unshift({id:Date.now(),receivedAt:new Date().toISOString(),from:session.envelope.mailFrom.address,to:session.envelope.rcptTo.map(x=>x.address),raw:Buffer.concat(chunks).toString('utf8')});callback()});stream.on('error',callback)}});
smtp.listen(1025,'127.0.0.1');
createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.setHeader('Cache-Control','no-store');if(req.method==='GET'&&req.url==='/messages'){res.end(JSON.stringify(messages));return}if(req.method==='DELETE'&&req.url==='/messages'){messages.length=0;res.end(JSON.stringify({ok:true}));return}res.statusCode=404;res.end(JSON.stringify({error:'Not found'}))}).listen(8025,'127.0.0.1');
console.log('Local mail tester: SMTP 127.0.0.1:1025, inbox http://127.0.0.1:8025/messages');
