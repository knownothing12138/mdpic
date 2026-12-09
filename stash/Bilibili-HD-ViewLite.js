// Bilibili HD legacy View narrow ad filter, v0.1.3 experimental.
// Field layout and ad signatures checked against beckyeeky/bilibili-cleaner-loon.
// No network access, persistent storage, keyword scans, or response content logs.
function rewriteHeaders(response, request, size) {
  const h={...(response.headers||{})}, q=request.headers||{};
  const key=(obj,name)=>Object.keys(obj).find(k=>k.toLowerCase()===name);
  const get=(obj,name)=>{const k=key(obj,name);return k===undefined?"":String(obj[k]);};
  const ua=get(q,"user-agent"), engine=get(q,"x-bili-moss-engine-type");
  const statusKey=key(h,"grpc-status"), existing=get(h,"grpc-status");
  const lenKey=key(h,"content-length");
  if(lenKey!==undefined)h[lenKey]=String(size);
  let added=false;
  // Biliverse documents this compatibility requirement for the HD MOSS engine.
  // Only on a successfully parsed and modified HTTP 200 response, and never
  // overwrite a server-provided status or add success to an explicit error.
  if(/bili-hd2\//i.test(ua)&&engine==="1"&&statusKey===undefined&&
     Number(response.status)===200&&!get(h,"grpc-message")&&!get(h,"grpc-status-details-bin")){
    h["grpc-status"]="0";added=true;
  }
  return {headers:h,added,hd:/bili-hd2\//i.test(ua),engine1:engine==="1",hadStatus:statusKey!==undefined};
}
function filterLegacyView(response, request, utils, log, done) {
  const started=Date.now();
  const MAX=4*1024*1024;
  function bytes(v) {
    if(v instanceof Uint8Array)return v;
    if(v instanceof ArrayBuffer)return new Uint8Array(v);
    if(ArrayBuffer.isView(v))return new Uint8Array(v.buffer,v.byteOffset,v.byteLength);
    throw new Error("no binary body");
  }
  function readVar(b,p,limit) {
    let n=0,shift=0;
    for(let i=0;i<5 && p<limit;i++) {
      const x=b[p++];n+=(x&127)*Math.pow(2,shift);
      if(!(x&128))return [n,p];
      shift+=7;
    }
    throw new Error("invalid field tag or length");
  }
  function skipVar(b,p) {
    for(let i=0;i<10&&p<b.length;i++)if(!(b[p++]&128))return p;
    throw new Error("invalid varint");
  }
  // Strong advertising markers only. No generic word or title matching.
  const markers=["type.googleapis.com/bilibili.ad.v1.","cm.bilibili.com/ldad","ad-complain","ad-introduce"].map(s=>Uint8Array.from(s,c=>c.charCodeAt(0)));
  function isAd(b,start,end) {
    for(const m of markers) {
      let i=start;
      while(i<=end-m.length) {
        i=b.indexOf(m[0],i);
        if(i<0||i>end-m.length)break;
        let j=1;while(j<m.length&&b[i+j]===m[j])j++;
        if(j===m.length)return true;
        i++;
      }
    }
    return false;
  }
  let patch={};
  try {
    const h=response.headers||{};
    const getHeader=k=>{const key=Object.keys(h).find(x=>x.toLowerCase()===k);return key===undefined?"":String(h[key]);};
    const status=getHeader("grpc-status");
    if(status&&status!=="0")throw new Error("non-success grpc status");
    const raw=bytes(response.bodyBytes!==undefined?response.bodyBytes:response.body);
    if(raw.length<5||raw.length>MAX||raw[0]>1)throw new Error("unsupported frame");
    const len=raw[1]*16777216+raw[2]*65536+raw[3]*256+raw[4];
    if(len!==raw.length-5)throw new Error("not a single unary frame");
    let body=raw.subarray(5);
    if(raw[0]===1){
      if(!utils||typeof utils.ungzip!=="function"|| (getHeader("grpc-encoding")&&!/^gzip$/i.test(getHeader("grpc-encoding"))))throw new Error("unsupported compression");
      body=bytes(utils.ungzip(body));
    }
    if(body.length>MAX)throw new Error("message too large");
    const cuts=[];let p=0,removed10=0,removed41=0,cutLen=0;
    while(p<body.length){
      if(Date.now()-started>350)throw new Error("local time budget exceeded");
      const start=p;const [tag,next]=readVar(body,p,body.length);p=next;
      if(tag===0||tag>0xffffffff)throw new Error("bad protobuf tag");
      const field=Math.floor(tag/8),wire=tag%8;
      if(field===0)throw new Error("zero field");
      if(wire===0)p=skipVar(body,p);
      else if(wire===1)p+=8;
      else if(wire===5)p+=4;
      else if(wire===2){
        const [size,value]=readVar(body,p,body.length);p=value+size;
        if(p>body.length)throw new Error("truncated field");
        if((field===10||field===41)&&isAd(body,value,p)){
          cuts.push([start,p]);cutLen+=p-start;
          if(field===10)removed10++;else removed41++;
        }
      }else throw new Error("unsupported wire type");
      if(p>body.length)throw new Error("truncated field");
    }
    if(cuts.length){
      const n=body.length-cutLen, out=new Uint8Array(n+5);
      out[0]=0;out[1]=n>>>24;out[2]=(n>>>16)&255;out[3]=(n>>>8)&255;out[4]=n&255;
      let from=0,to=5;
      for(const [a,b] of cuts){out.set(body.subarray(from,a),to);to+=a-from;from=b;}
      out.set(body.subarray(from),to);
      // A zero compression flag denotes an uncompressed message even when
      // grpc-encoding advertises gzip. Leave gRPC metadata and other fields intact.
      const fixed=rewriteHeaders(response,request,out.length);
      patch={body:out,headers:fixed.headers};
      log("[BiliHD-ViewLite v0.1.3] hd="+fixed.hd+" engine1="+fixed.engine1+" hadStatus="+fixed.hadStatus+" addedStatus="+fixed.added+" originalBytes="+raw.length+" newBytes="+out.length);
      log("[BiliHD-ViewLite] removed related="+removed10+" standalone="+removed41+" ms="+(Date.now()-started));
    } else log("[BiliHD-ViewLite] no matching ads; original response kept ms="+(Date.now()-started));
  }catch(e){log("[BiliHD-ViewLite] unchanged: "+String(e.message||e));}
  return done(patch);
}
filterLegacyView($response, $request, typeof $utils === 'undefined' ? null : $utils, s => console.log(s), p => $done(p));
