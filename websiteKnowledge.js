const https = require("node:https");
const dns = require("node:dns").promises;
const net = require("node:net");

function publicIPv4(ip) {
  if (net.isIP(ip) !== 4) return false;
  const [a,b,c] = ip.split(".").map(Number);
  return !(a===0 || a===10 || a===127 || a>=224 ||
    (a===100 && b>=64 && b<=127) || (a===169 && b===254) ||
    (a===172 && b>=16 && b<=31) || (a===192 && [0,168].includes(b)) ||
    (a===192 && b===88 && c===99) || (a===198 && [18,19,51].includes(b)) ||
    (a===203 && b===0 && c===113));
}

function validateUrl(value) {
  if (typeof value !== "string" || value.length > 2048) throw new Error("Invalid URL");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      net.isIP(url.hostname) || !url.hostname.includes(".") ||
      /\.(local|localhost|internal|test|invalid|onion|home|lan)\.?$/i.test(url.hostname))
    throw new Error("Only public HTTPS websites are supported");
  url.hash = "";
  return url;
}

async function fetchPage(url, signal) {
  signal.throwIfAborted();
  const addresses = await dns.resolve4(url.hostname);
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(ip => !publicIPv4(ip))) throw new Error("Non-public address");
  return new Promise((resolve,reject) => {
    const request = https.get(url, {
      agent:false, family:4, autoSelectFamily:false, signal,
      lookup: (_host, options, callback) => options.all
        ? callback(null,[{address:addresses[0],family:4}])
        : callback(null,addresses[0],4),
      headers: {"User-Agent":"AutoMindKnowledgeBot/1.0", "Accept":"text/html,text/plain", "Accept-Encoding":"identity"}
    }, response => {
      if (response.statusCode !== 200 || !/^(text\/html|text\/plain)(;|$)/i.test(response.headers["content-type"]||"") ||
          !["identity",undefined].includes(response.headers["content-encoding"])) {
        response.destroy(); reject(new Error("Unsupported response")); return;
      }
      let size=0; const chunks=[];
      response.on("data",chunk=>{
        size+=chunk.length;
        if(size>512000){response.destroy(new Error("Page too large"));return;}
        chunks.push(chunk);
      });
      response.on("error",reject);
      response.on("end",()=>resolve(Buffer.concat(chunks).toString("utf8")));
    });
    request.on("error",reject);
    request.setTimeout(6000,()=>request.destroy(new Error("Timeout")));
  });
}

function extractText(html) {
  return html.replace(/<!--[\s\S]*?-->/g," ")
    .replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1\s*>/gi," ")
    .replace(/<[^>]*>/g," ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|apos|#39);/gi, m=>({"&nbsp;":" ","&amp;":"&","&lt;":"<","&gt;":">","&quot;":'"',"&apos;":"'","&#39;":"'"}[m.toLowerCase()]||" "))
    .replace(/\s+/g," ").trim().slice(0,16000);
}

module.exports={validateUrl,publicIPv4,fetchPage,extractText};
