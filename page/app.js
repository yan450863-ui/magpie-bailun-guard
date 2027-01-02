const $=id=>document.getElementById(id)
const form=$('options')
const defaults={
  "enabled": true,
  "callGuardEnabled": true,
  "inheritApprovalPolicy": false,
  "providers": [
    "xingchiapi",
    "o",
    "key-rou",
    "pirten",
    "2pirten"
  ],
  "maxTurns": 95,
  "pirtenTurns": 75,
  "keepRecentTurns": 30,
  "maxDigestChars": 18000,
  "logCompactions": true,
  "tokenProviders": [],
  "openMindsTokenBudget": 260000,
  "openMindsFoldStep": 50000,
  "oImageCompressionEnabled": true,
  "pirtenAllowedRoots": [],
  "pirtenBlockedRoots": [],
  "pirtenVisionModel": "off",
  "pirtenAudioModel": "local-wav",
  "gatewayPort": 3425,
  "keyRouAutoRecover": true,
  "ogRoute90": false
}
const list=id=>[...new Set($(id).value.split(id.endsWith('Roots')?/\r?\n/:/[,，\n]/).map(s=>s.trim()).filter(Boolean))]
function status(text,error=false){$('state').textContent=text;$('state').dataset.error=String(error)}
function preview(){
  $('inheritApprovalPolicy').disabled=!$('callGuardEnabled').checked
  const max=Number($('maxTurns').value), keep=Number($('keepRecentTurns').value)
  $('keepRecentTurns').max=String(max-5)
  const p=Number($('pirtenTurns').value)
  $('preview').textContent=keep<=max-5?'满 '+max+' 轮整理前 '+(max-keep)+' 轮，保留最近 '+keep+' 轮。':'保留轮数至少比阈值少 5。'
  $('pirtenPreview').textContent='满 '+p+' 轮，保留最近 '+Math.min(keep,p-5)+' 轮。'
}
let timer,revision=0,saving=false,queued=false
function schedule(immediate){
  preview();clearTimeout(timer);timer=null;revision++;queued=false
  $('retry').hidden=true;status('保存中…')
  if(immediate)return save()
  timer=setTimeout(()=>{timer=null;save()},600)
}
form.oninput=e=>schedule(e.target.type==='checkbox')
form.onchange=()=>{if(timer)return schedule(true)}
form.onsubmit=e=>{e.preventDefault();return schedule(true)}
$('retry').onclick=()=>schedule(true)
async function save(){
  if(saving){queued=true;return}
  const current=revision
  const next={}
  for(const [id,def] of Object.entries(defaults)){
    const el=$(id)
    if(el.validity&&!el.validity.valid){
      const name=el.closest('label')?.textContent.trim()||id
      return status('未保存 · '+name+'，'+el.validationMessage,true)
    }
    next[id]=Array.isArray(def)?list(id):typeof def==='number'?el.valueAsNumber:typeof def==='boolean'?el.checked:el.value.trim()||def
  }
  for(const id of ['pirtenVisionModel','pirtenAudioModel']){
    const m=next[id]
    if(m!==defaults[id]&&(!/^[-a-z0-9_.]+\/[^\s]+$/i.test(m)||/^2?pirten\//i.test(m)))return status('请使用其他供应商的完整模型 ID',true)
  }
  if(next.tokenProviders.some(id=>!next.providers.includes(id)))return status('请先将 token 策略的 ID 加入供应商列表',true)
  saving=true
  try{
    await magpie.options.set(next)
    if(current===revision)status('✓ 已保存')
  }catch(error){
    if(current===revision){
      status('保存失败 · '+(error?.message||'请检查 Magpie 连接'),true)
      $('retry').hidden=false
    }
  }finally{
    saving=false
    if(queued){queued=false;return save()}
  }
}
async function init(){
  try{
    await magpie.ready
    const saved=await magpie.options.get()
    for(const [id,def] of Object.entries(defaults)){
      const val=saved?.[id]??def
      if(typeof def==='boolean')$(id).checked=val
      else $(id).value=Array.isArray(val)?val.join(id.endsWith('Roots')?'\n':', '):val
    }
    preview();$('controls').disabled=false;status('已开启自动保存')
  }catch{status('请在 Magpie 插件页中打开并检查读取权限',true)}
}
init()
