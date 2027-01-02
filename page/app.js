const $=id=>document.getElementById(id)
const form=$('options'), button=form.querySelector('button')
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
form.oninput=()=>{preview();status('尚未保存')}
form.onsubmit=async event=>{
  event.preventDefault()
  const next={}
  for(const [id,def] of Object.entries(defaults)){
    const el=$(id)
    next[id]=Array.isArray(def)?list(id):typeof def==='number'?el.valueAsNumber:typeof def==='boolean'?el.checked:el.value.trim()||def
  }
  for(const id of ['pirtenVisionModel','pirtenAudioModel']){
    const m=next[id]
    if(m!==defaults[id]&&(!/^[-a-z0-9_.]+\/[^\s]+$/i.test(m)||/^2?pirten\//i.test(m)))return status('请使用其他供应商的完整模型 ID',true)
  }
  if(next.tokenProviders.some(id=>!next.providers.includes(id)))return status('请先将 token 策略的 ID 加入供应商列表',true)
  button.disabled=$('controls').disabled=true
  try{await magpie.options.set(next);status('设置已保存')}catch{status('保存失败，请稍后重试',true)}
  finally{button.disabled=$('controls').disabled=false}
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
    preview();button.disabled=$('controls').disabled=false;status('配置已载入')
  }catch{status('请在 Magpie 插件页中打开并检查读取权限',true)}
}
init()
