// Explicit installer and local checks. Magpie owns downloads and future updates.
import {spawnSync} from 'node:child_process'
import {isDeepStrictEqual,parseArgs} from 'node:util'
import {existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const name='magpie-bailun-guard', source='github:yan450863-ui/'+name
const read=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))
class SetupError extends Error {}
function check(ok,message) { if (!ok) throw new SetupError(message) }

export function findGuard(result) {
  const {plugins,loaded}=Array.isArray(result)?{plugins:result}:result
  check(Array.isArray(plugins),'不支持当前 Magpie 的插件列表格式。请核对程序版本。')
  const ours=plugins.filter(p=>p.spec===source || p.spec?.startsWith(source+'#'))
  const clash=plugins.some(p=>!p.off && !ours.includes(p) && /百轮守护|(?:xingchi|magpie)-turn-guard|magpie-bailun-guard|turn-guard\.middleware|OG轮数保护/i.test(p.spec))
  const local=loaded?.some(p=>!ours.some(x=>x.spec===p.spec) && p.files?.some(f=>/[\\/]turn-guard\.middleware\.js$/i.test(f)))
  check(!clash && !local && ours.length<2,'检测到其他守护插件、重复安装或本地副本。请确认保留哪个版本，脚本不会停用其他插件。')
  return ours[0]
}
export function preserved(before,after) {
  return !!after && (!before || (!!before.off===!!after.off && before.autoUpdate===after.autoUpdate && isDeepStrictEqual(before.options,after.options)))
}
function binary(opt) {
  if (opt.cli) return opt.cli
  const home=opt['magpie-home']
  if (!home && process.env.MAGPIE_CLI) return process.env.MAGPIE_CLI
  const names=process.platform==='win32'?['magpie-windows-'+(process.arch==='arm64'?'arm64':'amd64')+'.exe','magpie.exe','magpie-cli-windows-amd64.exe']:['magpie','Contents/MacOS/magpie']
  if (home) {
    const exe=names.map(n=>resolve(home,n)).find(f=>existsSync(f))
    check(exe,'指定目录中找不到 Magpie，请使用 --cli 指定程序。')
    return exe
  }
  return 'magpie'
}
function backup(dir) {
  const files=['plugins.json','plugins.yml'].filter(f=>existsSync(join(dir,f)))
  if (!files.length) return
  const dest=join(dir,'backups','bailun-'+Date.now())
  mkdirSync(dest,{recursive:true,mode:0o700})
  for (const file of files) writeFileSync(join(dest,file),readFileSync(join(dir,file)),{mode:0o600,flag:'wx'})
  console.log('配置已在数据目录内备份到 backups/'+dest.split(/[\\/]/).pop())
}
function main() {
  const {values:opt}=parseArgs({options:{install:{type:'boolean'},check:{type:'boolean'},'follow-main':{type:'boolean'},'auto-update':{type:'string'},cli:{type:'string'},'magpie-home':{type:'string'},'data-dir':{type:'string'}}})
  const auto=opt['auto-update']
  check(!(opt.check && (opt.install || auto)) && (!opt['follow-main'] || opt.install) && [undefined,'on','off','default'].includes(auto),'请按 AI-INSTALL.md 选择安装、自检或更新开关。')
  const cli=binary(opt)
  function run(...args) {
    const r=spawnSync(cli,args,{encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:8*1024*1024})
    check(!r.error && r.status===0,'Magpie '+args.slice(0,2).join(' ')+' 未成功。请检查 --cli、Magpie 版本、Bun 与网络。')
    return r.stdout.replace(/\x1b\[[0-9;]*m/g,'')
  }
  const dir=run('data').match(/^files:\s*(.+)$/mi)?.[1].trim()
  check(dir && existsSync(dir),'无法确认 Magpie 数据目录。请先运行目标 Magpie，再检查 magpie data。')
  if (opt['data-dir']) check(realpathSync(opt['data-dir'])===realpathSync(dir),'程序使用的数据目录与 --data-dir 不符，已停止。请指定正确的 --cli。')
  const version=run('--version').match(/\d+\.\d+\.\d+/)?.[0]
  console.log('Magpie',version || '版本未知')
  const manifest=join(dir,'plugins','node_modules',name,'package.json')
  const target=read(new URL('./package.json',import.meta.url)).version
  const older=version=>version.localeCompare(target,'en',{numeric:true})<0
  const list=()=>JSON.parse(run('plugin','list','--json'))
  let state=list(), item=findGuard(state)
  const pinned=item && ![source,source+'#main'].includes(item.spec)
  check(!pinned || opt['follow-main'],'已固定其他版本。确定要改为跟踪主分支时使用 --install --follow-main。')
  const needsInstall=opt.install && (!item || item.spec!==source || !existsSync(manifest) || older(read(manifest).version))
  if (needsInstall || (item && auto && auto!==(item.autoUpdate || 'default'))) backup(dir)
  if (needsInstall) {
    const before=item
    run('plugin','add',source)
    // Some Bun versions reuse the old commit when the dependency text is unchanged.
    if (before?.spec===source && older(read(manifest).version)) {
      run('plugin','add',source+'#main')
      run('plugin','add',source)
    }
    state=list()
    item=findGuard(state)
    check(item?.spec===source && preserved(before,item),'来源、选项、启停状态或更新偏好发生变化。请核对本地备份。')
  }
  check(item && existsSync(manifest),'未安装或找不到包。确认目标 Magpie 后执行 --install。')
  const pkg=read(manifest)
  check(pkg.name===name && pkg.magpie?.name==='百轮守护增强版' && !older(pkg.version),'版本或名称不符。请在 Magpie 已安装列表检查本插件的更新，再运行 --check。')
  if (!item.off) {
    const lines=run('plugin','list').split(/\r?\n/)
    const start=lines.findIndex(s=>s.startsWith(item.spec+' ('+name+' '+pkg.version+')'))
    const hook=lines.slice(start+1).find(line=>line.length && (!/^\s/.test(line) || /async gateway hook/.test(line)))
    const mw=state.middleware?.[item.spec]
    check(start>=0 && /^\s+async gateway hook\s+.*onRequest/.test(hook) && state.loaded?.some(p=>p.spec===item.spec) && ['onRequest','onProvider','onEvent'].every(h=>mw?.hooks?.includes(h)) && !mw.failures,'加载检查未通过。请检查 Magpie、Bun、插件日志和重复安装。')
  }
  if (auto && auto!==(item.autoUpdate || 'default')) {
    run('plugin','autoupdate',name,auto)
    item=findGuard(list())
    check((item?.autoUpdate || 'default')===auto,'更新偏好未生效，请在插件详情页核对。')
  }
  const options={...pkg.magpie.options,...item.options}
  console.log(pkg.magpie.name,pkg.version,'· GitHub 主分支 ·',item.off?'保留停用，跳过运行检查':'请求钩子及三项中间件已加载')
  console.log('更新偏好',item.autoUpdate==='on'?'自动更新':'有新版时提醒',item.off?'（停用期间不检查）':'')
  if (!options.enabled) console.log('插件内部总开关已关闭，保留原设置。')
  const sharp=spawnSync(process.execPath,['-e',"require('sharp')({create:{width:1,height:1,channels:3,background:'white'}}).png().toBuffer().catch(()=>process.exit(1))"],{cwd:dirname(manifest),windowsHide:true,timeout:10000,stdio:'ignore'})
  console.log(sharp.status===0?'sharp 已通过本地图片编码检查':'警告：sharp 不可用，O 站可能保留原图。请检查可选依赖。')
  if (item.off || !options.enabled) return
  if (options.ogRoute90) {
    const settings=join(dir,'settings.json')
    console.log(existsSync(settings) && /^group\/[\w.-]+$/.test(read(settings).codexCompactModel)?'已指定摘要分组，请确认路由与费用。':'未找到有效摘要分组，将尝试本地文字回退。')
  }
  const providers=join(dir,'providers.json')
  const rows=existsSync(providers)?read(providers).providers:[]
  const ids=Array.isArray(rows)?rows.map(p=>p.id):[]
  const known=['xingchiapi','o','key-rou','pirten','2pirten','openminds'].filter(id=>ids.includes(id))
  for (const id of known) {
    const history=!options.providers.includes(id)?'不折叠':options.tokenProviders.includes(id)?'按 token':options.ogRoute90 && ['o','key-rou'].includes(id)?'分组摘要阈值 '+options.maxTurns:'本地折叠阈值 '+(['pirten','2pirten'].includes(id)?options.pirtenTurns:options.maxTurns)
    const extra=id==='o'?'图片压缩'+(options.oImageCompressionEnabled?'已开':'已关'):id==='key-rou'?'工具卡顿重连'+(options.keyRouAutoRecover?'已开':'已关'):id.endsWith('pirten')?'外发检查已开':''
    console.log(id,history,extra)
  }
  if (!known.length) console.log('本地配置未发现常用站点 ID，请按实际供应商名称核对折叠列表。')
  console.log('安装与配置检查完成，未调用模型。')
}
if (process.argv[1] && realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))) {
  try { main() } catch (e) {
    console.error(e instanceof SetupError?e.message:'检查未完成。请核对参数、数据目录权限和配置格式，详见 AI-INSTALL.md。')
    process.exitCode=1
  }
}
