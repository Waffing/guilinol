type Hints={architecture?:string;bitness?:string;wow64?:boolean}
type HintNavigator={userAgent?:string;userAgentData?:{getHighEntropyValues(keys:string[]):Promise<Hints>}}

export function collisionProfile(ua:string,hints:Hints={}){
  const arch=hints.wow64||/WOW64/i.test(ua)?'wow64':
    (/arm/i.test(hints.architecture??'')&&hints.bitness==='32')||/armv[5-8]l/i.test(ua)?'arm32':
    (hints.architecture==='x86'&&hints.bitness==='64')||/x86_64|Win64|x64/i.test(ua)?'x64':'unknown'
  const compact=arch==='wow64'||arch==='arm32'||/MicroMessenger|MQQBrowser|\bQQ\//i.test(ua)
  return {arch,compact,faceBudget:compact?90000:Infinity}
}

export function updateCollisionBudget(tight:boolean,residentFaces:number,limit:number){
  return tight?residentFaces>=limit*0.7:residentFaces>=limit
}

export async function readCollisionProfile(nav?:HintNavigator){
  let hints:Hints|undefined
  try{hints=await nav?.userAgentData?.getHighEntropyValues(['architecture','bitness','wow64'])}catch{}
  return collisionProfile(nav?.userAgent??'',hints)
}
