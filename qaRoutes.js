const crypto = require("node:crypto");
const ROOT = "https://api.github.com/repos/readyToRule/ai-automation-website";
const WORKFLOW = "/actions/workflows/qa-regression.yml";
const CASES = [{id:"AUTH-001",title:"Unauthorized dashboard access"},{id:"NAV-001",title:"Login navigation"}];
const PUBLIC_CASES=[{id:"WEB-001",title:"Public page responds and renders"},{id:"WEB-002",title:"Document has a title"}];
const DEFAULT_TARGET="https://ai-automation-website-puce.vercel.app/";
function targets(){
  return [...new Set([DEFAULT_TARGET,...(process.env.QA_APPROVED_URLS||"").split(",").map(s=>s.trim()).filter(Boolean)])].filter(s=>{
    try{const u=new URL(s);return u.protocol==="https:"&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&u.hostname.includes(".")&&!require("node:net").isIP(u.hostname)&&!u.hostname.endsWith(".local");}catch{return false;}
  });
}
const usage = new Map();
let dispatching = false;
async function github(path, method="GET", body) {
  const response = await fetch(ROOT+path, {method, headers:{Authorization:"Bearer "+process.env.QA_GITHUB_TOKEN,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error("GitHub status "+response.status);
  return response.status===204?null:response.json();
}
function signature(id,user,suite="regression") {return crypto.createHmac("sha256",process.env.QA_GITHUB_TOKEN).update(id+":"+user+":"+suite).digest("hex");}
function mount(app, requireAuth) {
  const guard = (req,res,next) => {
    res.set("Cache-Control","no-store");
    if (!process.env.QA_GITHUB_TOKEN || !process.env.QA_ALLOWED_EMAIL) return res.status(503).json({error:"QA runner is not configured. Contact administrator."});
    if (!req.user.email_confirmed_at || req.user.email?.toLowerCase()!==process.env.QA_ALLOWED_EMAIL.trim().toLowerCase()) return res.status(403).json({error:"QA pilot access is restricted."});
    next();
  };
  app.post("/qa/projects/approve",requireAuth,guard,async(req,res)=>{
    const {projectId,authorized}=req.body||{};
    if(authorized!==true||typeof projectId!=="string"||!/^[a-f0-9-]{36}$/.test(projectId))return res.status(400).json({error:"Confirm organizational authorization first."});
    try{
      const endpoint=process.env.SUPABASE_URL.replace(/\/$/,"")+"/rest/v1/qa_projects?id=eq."+projectId+"&owner_id=eq."+req.user.id;
      const headers={apikey:process.env.SUPABASE_ANON_KEY,Authorization:req.get("authorization"),"Content-Type":"application/json"};
      const response=await fetch(endpoint+"&select=id,url,environment",{headers,signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw new Error("Project lookup failed");
      const [project]=await response.json();
      if(!project)return res.status(404).json({error:"Project not found."});
      const {validateUrl,publicIPv4}=require("./websiteKnowledge");
      const url=validateUrl(project.url);
      if(url.search||url.hash)throw new Error("Invalid URL");
      const resolver=new (require("node:dns").promises.Resolver)({timeout:2000,tries:1});
      const addresses=await resolver.resolve4(url.hostname);
      if(!addresses.length||addresses.some(ip=>!publicIPv4(ip)))return res.status(400).json({error:"Target must resolve to public IPv4 addresses."});
      const receipt=crypto.createHmac("sha256",process.env.QA_GITHUB_TOKEN).update(JSON.stringify([req.user.id,project.id,project.url,project.environment,"authorization-v1"])).digest("hex");
      const saved=await fetch(endpoint,{method:"PATCH",headers,body:JSON.stringify({approval_receipt:receipt}),signal:AbortSignal.timeout(8000)});
      if(!saved.ok)throw new Error("Approval storage failed");
      res.json({approved:true,executionEnabled:targets().includes(project.url)});
    }catch(e){console.error("QA approval",e.name);res.status(422).json({error:"Unable to verify public DNS or save approval. Check the URL and database setup."});}
  });
  app.get("/qa/projects/approvals",requireAuth,guard,async(req,res)=>{
    try{
      const response=await fetch(process.env.SUPABASE_URL.replace(/\/$/,"")+"/rest/v1/qa_projects?select=id,url,environment,approval_receipt&owner_id=eq."+req.user.id,{headers:{apikey:process.env.SUPABASE_ANON_KEY,Authorization:req.get("authorization")},signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw new Error("Project lookup failed");
      const rows=await response.json();
      res.json({approved:rows.filter(p=>p.approval_receipt===crypto.createHmac("sha256",process.env.QA_GITHUB_TOKEN).update(JSON.stringify([req.user.id,p.id,p.url,p.environment,"authorization-v1"])).digest("hex")).map(p=>p.id)});
    }catch(e){res.status(503).json({error:"Approval storage unavailable."});}
  });
  app.get("/qa/targets",requireAuth,guard,(req,res)=>res.json({targets:targets()}));
  app.post("/qa/runs",requireAuth,guard,async(req,res)=>{
    const suite=req.body?.suite||"regression";
    const target=req.body?.target||DEFAULT_TARGET;
    if(!["regression","public"].includes(suite)||!targets().includes(target)||(suite==="regression"&&target!==DEFAULT_TARGET))return res.status(400).json({error:"Select an approved target and suite."});
    const now=Date.now(), user=req.user.id;
    if(dispatching || now-(usage.get(user)||0)<120000) return res.status(429).json({error:"Wait two minutes before starting another run."});
    dispatching=true; usage.set(user,now);
    const id=crypto.randomUUID();
    try {
      const active=await github(WORKFLOW+"/runs?per_page=10");
      if(active.workflow_runs.some(r=>r.status!=="completed")) return res.status(409).json({error:"A regression run is already active."});
      await github(WORKFLOW+"/dispatches","POST",{ref:"main",inputs:{request_id:id,suite,target_url:target}});
      res.status(202).json({id,ticket:signature(id,user,suite),suite,cases:suite==="public"?PUBLIC_CASES:CASES});
    } catch(e){console.error("QA dispatch",e.message);res.status(502).json({error:"Unable to start regression. Check runner configuration."});}
    finally{dispatching=false;}
  });
  app.get("/qa/runs/:id/evidence",requireAuth,guard,async(req,res)=>{
    const id=req.params.id,ticket=req.get("x-qa-ticket")||"",suite=req.get("x-qa-suite")||"regression";
    if(!/^[a-f0-9-]{36}$/.test(id)||!/^[a-f0-9]{64}$/.test(ticket)||!crypto.timingSafeEqual(Buffer.from(ticket),Buffer.from(signature(id,req.user.id,suite))))return res.status(404).json({error:"Run not found."});
    try{
      const data=await github(WORKFLOW+"/runs?event=workflow_dispatch&branch=main&per_page=50");
      const run=data.workflow_runs.find(r=>r.display_title==="QA "+id);
      if(!run||run.status!=="completed")return res.status(409).json({error:"Evidence is not ready."});
      const list=await github("/actions/runs/"+run.id+"/artifacts");
      const artifact=list.artifacts.find(a=>a.name==="qa-regression-report"&&!a.expired);
      if(!artifact)return res.status(404).json({error:"No evidence archive is available."});
      if(artifact.size_in_bytes>25000000)return res.status(413).json({error:"Evidence exceeds download limit."});
      const response=await fetch(ROOT+"/actions/artifacts/"+artifact.id+"/zip",{headers:{Authorization:"Bearer "+process.env.QA_GITHUB_TOKEN,Accept:"application/vnd.github+json"},redirect:"manual",signal:AbortSignal.timeout(15000)});
      const location=response.headers.get("location");
      if(response.status!==302||!location||new URL(location).protocol!=="https:")throw new Error("Archive unavailable");
      const zip=await fetch(location,{redirect:"error",signal:AbortSignal.timeout(30000)});
      if(!zip.ok||!zip.body)throw new Error("Archive unavailable");
      const reader=zip.body.getReader();let size=0;const chunks=[];
      while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>25000000){await reader.cancel();return res.status(413).json({error:"Evidence exceeds download limit."});}chunks.push(Buffer.from(value));}
      res.type("application/zip").attachment("qa-evidence-"+run.run_number+".zip").send(Buffer.concat(chunks));
    }catch(e){console.error("QA evidence",e.name);res.status(502).json({error:"Unable to retrieve evidence."});}
  });
  app.get("/qa/runs/:id",requireAuth,guard,async(req,res)=>{
    const id=req.params.id, ticket=req.get("x-qa-ticket")||"", suite=req.get("x-qa-suite")||"regression";
    if(!/^[a-f0-9-]{36}$/.test(id)||!/^[a-f0-9]{64}$/.test(ticket)||!crypto.timingSafeEqual(Buffer.from(ticket),Buffer.from(signature(id,req.user.id,suite)))) return res.status(404).json({error:"Run not found."});
    try {
      const data=await github(WORKFLOW+"/runs?event=workflow_dispatch&branch=main&per_page=50");
      const run=data.workflow_runs.find(r=>r.display_title==="QA "+id);
      if(!run) return res.json({status:"queued",cases:(suite==="public"?PUBLIC_CASES:CASES).map(c=>({...c,status:"pending"}))});
      const jobs=await github("/actions/runs/"+run.id+"/jobs");
      const steps=jobs.jobs.flatMap(j=>j.steps||[]);
      const selected=suite==="public"?PUBLIC_CASES:CASES;
      const cases=selected.map(c=>{
        const s=steps.find(x=>x.name===c.id);
        return {...c,status:s?.conclusion==="success"?"passed":s?.conclusion==="failure"?"failed":s?.status==="in_progress"?"running":run.status==="completed"?"blocked":"pending"};
      });
      res.json({stages:steps.map(s=>({name:s.name,status:s.status,conclusion:s.conclusion,startedAt:s.started_at,finishedAt:s.completed_at})),status:run.status,conclusion:run.conclusion,cases,startedAt:run.run_started_at,finishedAt:run.status==="completed"?run.updated_at:null,runNumber:run.run_number});
    }catch(e){console.error("QA status",e.message);res.status(502).json({error:"Unable to retrieve execution status."});}
  });
}
module.exports=mount;
