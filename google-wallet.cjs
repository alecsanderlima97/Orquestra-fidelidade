const crypto=require('node:crypto'),fs=require('node:fs');
const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
function config(){
  if(!process.env.GOOGLE_ISSUER_ID||!process.env.GOOGLE_LOGO_URL)return null;
  try{
    let raw=process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    if(!raw&&process.env.GOOGLE_SERVICE_ACCOUNT_BASE64)raw=Buffer.from(process.env.GOOGLE_SERVICE_ACCOUNT_BASE64,'base64').toString('utf8');
    if(!raw&&process.env.GOOGLE_SERVICE_ACCOUNT_FILE)raw=fs.readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE,'utf8');
    if(!raw)return null;
    return {issuer:process.env.GOOGLE_ISSUER_ID,sa:JSON.parse(raw),logo:process.env.GOOGLE_LOGO_URL}
  }catch(e){throw Error('Credenciais do Google Wallet inválidas.')}
}
function sign(payload,sa){let data=enc({alg:'RS256',typ:'JWT'})+'.'+enc(payload);return data+'.'+crypto.sign('RSA-SHA256',Buffer.from(data),sa.private_key).toString('base64url')}
let cached=null;
async function access(sa){if(cached&&cached.until>Date.now())return cached.token;let now=Math.floor(Date.now()/1000),assertion=sign({iss:sa.client_email,scope:'https://www.googleapis.com/auth/wallet_object.issuer',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600},sa);let r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})});if(!r.ok)throw Error('Falha na autenticação Google Wallet.');let d=await r.json();cached={token:d.access_token,until:Date.now()+(d.expires_in-60)*1000};return cached.token}
async function api(sa,method,route,data){let r=await fetch('https://walletobjects.googleapis.com/walletobjects/v1/'+route,{method,headers:{Authorization:'Bearer '+await access(sa),'Content-Type':'application/json'},...(data?{body:JSON.stringify(data)}:{})});return r}
function ids(cfg,b,c){return {classId:cfg.issuer+'.b_'+b.id,objectId:cfg.issuer+'.c_'+c.id}}
function points(b,c){return {label:'Selos',balance:{string:c.visits+' / '+b.goal}}}
async function ensure(b,c){let cfg=config();if(!cfg)throw Error('Google Wallet não configurada.');let {classId,objectId}=ids(cfg,b,c);let cls={id:classId,issuerName:b.name,programName:b.name,programLogo:{sourceUri:{uri:cfg.logo}},reviewStatus:'UNDER_REVIEW',hexBackgroundColor:'#254d38'};
let r=await api(cfg.sa,'GET','loyaltyClass/'+classId);if(r.status===404){r=await api(cfg.sa,'POST','loyaltyClass',cls);if(!r.ok&&r.status!==409)throw Error('Não foi possível criar a classe Google Wallet.')}else if(!r.ok)throw Error('Falha ao consultar classe Google Wallet.');
let obj={id:objectId,classId,state:'ACTIVE',accountId:c.id,accountName:c.name,loyaltyPoints:points(b,c),textModulesData:[{id:'reward',header:'Recompensa',body:b.reward}]};
r=await api(cfg.sa,'GET','loyaltyObject/'+objectId);if(r.status===404){r=await api(cfg.sa,'POST','loyaltyObject',obj);if(!r.ok&&r.status!==409)throw Error('Não foi possível criar o cartão Google Wallet.')}else if(!r.ok)throw Error('Falha ao consultar cartão Google Wallet.');
await update(b,c);
return 'https://pay.google.com/gp/v/save/'+sign({iss:cfg.sa.client_email,aud:'google',typ:'savetowallet',iat:Math.floor(Date.now()/1000),payload:{loyaltyObjects:[{id:objectId,classId}]}},cfg.sa)}
async function update(b,c){let cfg=config();if(!cfg)return;let {objectId}=ids(cfg,b,c);let r=await api(cfg.sa,'PATCH','loyaltyObject/'+objectId,{loyaltyPoints:points(b,c),textModulesData:[{id:'reward',header:'Recompensa',body:b.reward}]});if(!r.ok)throw Error('Falha ao atualizar Google Wallet.')}
module.exports={config,ensure,update};
