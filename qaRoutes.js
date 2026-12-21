const crypto = require("node:crypto");
const ROOT = "https://api.github.com/repos/readyToRule/ai-automation-website";
const WORKFLOW = "/actions/workflows/qa-regression.yml";
const CASES = [{id:"AUTH-001",title:"Unauthorized dashboard access"},{id:"NAV-001",title:"Login navigation"}];
const usage = new Map();
let dispatching = false;
async function github(path, method="GET", body) {
  const response = await fetch(ROOT+path, {method, headers:{Authorization:"Bearer "+process.env.QA_GITHUB_TOKEN,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28","Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw new Error("GitHub status "+response.status);
  return response.status===204?null:response.json();
}
function signature(id,user) {return crypto.createHmac("sha256",process.env.QA_GITHUB_TOKEN).update(id+":"+user).digest("hex");}
function mount(app, requireAuth) {
  const guard = (req,res,next) => {
    res.set("Cache-Control","no-store");
    if (!process.env.QA_GITHUB_TOKEN || !process.env.QA_ALLOWED_EMAIL) return res.status(503).json({error:"QA runner is not configured. Contact administrator."});
    if (!req.user.email_confirmed_at || req.user.email?.toLowerCase()!==process.env.QA_ALLOWED_EMAIL.trim().toLowerCase()) return res.status(403).json({error:"QA pilot access is restricted."});
    next();
  };
  app.post("/qa/runs",requireAuth,guard,async(req,res)=>{
    const now=Date.now(), user=req.user.id;
    if(dispatching || now-(usage.get(user)||0)<120000) return res.status(429).json({error:"Wait two minutes before starting another run."});
    dispatching=true; usage.set(user,now);
    const id=crypto.randomUUID();
    try {
      const active=await github(WORKFLOW+"/runs?per_page=10");
      if(active.workflow_runs.some(r=>r.status!=="completed")) return res.status(409).json({error:"A regression run is already active."});
      await github(WORKFLOW+"/dispatches","POST",{ref:"main",inputs:{request_id:id}});
      res.status(202).json({id,ticket:signature(id,user)});
    } catch(e){console.error("QA dispatch",e.message);res.status(502).json({error:"Unable to start regression. Check runner configuration."});}
    finally{dispatching=false;}
  });
  app.get("/qa/runs/:id",requireAuth,guard,async(req,res)=>{
    const id=req.params.id, ticket=req.get("x-qa-ticket")||"";
    if(!/^[a-f0-9-]{36}$/.test(id)||!/^[a-f0-9]{64}$/.test(ticket)||!crypto.timingSafeEqual(Buffer.from(ticket),Buffer.from(signature(id,req.user.id)))) return res.status(404).json({error:"Run not found."});
    try {
      const data=await github(WORKFLOW+"/runs?event=workflow_dispatch&branch=main&per_page=50");
      const run=data.workflow_runs.find(r=>r.display_title==="QA "+id);
      if(!run) return res.json({status:"queued",cases:CASES.map(c=>({...c,status:"pending"}))});
      const jobs=await github("/actions/runs/"+run.id+"/jobs");
      const steps=jobs.jobs.flatMap(j=>j.steps||[]);
      const cases=CASES.map(c=>{
        const s=steps.find(x=>x.name===c.id);
        return {...c,status:s?.conclusion==="success"?"passed":s?.conclusion==="failure"?"failed":s?.status==="in_progress"?"running":run.status==="completed"?"blocked":"pending"};
      });
      res.json({status:run.status,conclusion:run.conclusion,cases,startedAt:run.run_started_at,finishedAt:run.status==="completed"?run.updated_at:null,runNumber:run.run_number});
    }catch(e){console.error("QA status",e.message);res.status(502).json({error:"Unable to retrieve execution status."});}
  });
}
module.exports=mount;
