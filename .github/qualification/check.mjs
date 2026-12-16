/** Independent Windows installer qualification with disposable, synthetic user data. */
import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import fs from 'node:fs'
import {join,resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'
import {chromium} from 'playwright-core'
import electron from 'electron'
assert.equal(process.env.HOSTED,'github-hosted')
assert.equal(process.env.GITHUB_ACTIONS,'true')
assert.equal(process.platform,'win32')
assert(!process.env.DSH_HOME)
const series=process.env.FROM_VERSION==='series'
const from=series?'9.2.2':process.env.FROM_VERSION, target='9.2.4'
assert(['9.2.2','9.2.3',target].includes(from))
const root=fs.mkdtempSync(join(process.env.RUNNER_TEMP,'科研 升级-'))
const dir=join(root,'ZeroWall Science'), exe=join(dir,'ZeroWallScience.exe')
const profile=join(process.env.APPDATA,'zerowall-science'), home=join(profile,'harness')
assert(!fs.existsSync(profile))
const output=resolve('results')
fs.mkdirSync(output)
const read=p=>JSON.parse(fs.readFileSync(p))
const json=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2)+'\n')
const log=(n,v)=>{json(join(output,n+'.json'),v);console.log(n,JSON.stringify(v))}
const run=(cmd,args)=>execFileSync(cmd,args,{windowsHide:true,timeout:240000,stdio:'inherit'})
const install=v=>{console.log('Installing',v);run(resolve('packages','zerowall-science-'+v+'-win-x64.exe'),['/S','/D='+dir]);assert(fs.existsSync(exe))}
const vault=seed=>run(electron,[resolve('vault.cjs'),...(seed?['--seed-data']:[])])
const skillRoot=join(home,'zerowall-skills'), state=join(skillRoot,'state.json'), folder=join(skillRoot,'imports','fixture'), file=join(folder,'SKILL.md')
const sample='---\nname: zw-example\ndescription: Sample project tool\n---\nRead the sample.\n'
const imported={id:'sample',name:'zw-example',description:'Sample project tool',path:file,root:folder,source:'file://fixture',commit:'a'.repeat(40)}
const database=join(home,'zerowall','research.sqlite')
const python=join(home,'dsh-runtimes','dsh-primary-runtime')
const marker=join(python,'qa-user-package.txt')
let records
function checkData(seed=false){
  assert(fs.existsSync(database),'Expected persistent research store')
  const db=new DatabaseSync(database)
  try{
    if(seed){
      const insert=db.prepare('INSERT INTO mcp_servers (id,name,server_name,transport,enabled,command,args_json,cwd,env_refs_json,url,header_refs_json,tool_call_timeout_ms,fail_on_startup_error,reconnect_enabled,reconnect_initial_delay_ms,reconnect_max_delay_ms,reconnect_max_attempts,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      const now=new Date().toISOString()
      insert.run('qa-one','QA local','qa_local','stdio',0,'node','["example.mjs"]',root,'{"QA_VAR":"ZW_FIXTURE"}','','{}',28041,0,0,100,2000,1,now,now)
      insert.run('qa-two','QA remote','qa_remote','streamable-http',0,'','[]','','{}','http://127.0.0.1:1/mcp','{"Authorization":"ZW_FIXTURE"}',41000,0,1,200,3000,2,now,now)
    }
    const rows=db.prepare("SELECT * FROM mcp_servers WHERE id IN ('qa-one','qa-two') ORDER BY id").all()
    if(seed)records=rows
    assert.equal(rows.length,2);assert.deepEqual(rows,records)
  }finally{db.close()}
  if(seed){
    fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(file,sample)
    const model=fs.existsSync(state)?read(state):{version:1,overrides:{},workspaceOverrides:{},topics:[],imports:[]}
    model.imports.push(imported);model.overrides['zw-example']=false;model.workspaceOverrides[root]={'zw-example':true};json(state,model)
    if(fs.existsSync(python))fs.writeFileSync(marker,'user data')
  }
  assert.equal(fs.readFileSync(file,'utf8'),sample)
  const model=read(state)
  assert.deepEqual(model.imports.find(i=>i.id==='sample'),imported)
  assert.equal(model.overrides['zw-example'],false);assert.equal(model.workspaceOverrides[root]['zw-example'],true)
  if(!seed){
    assert(fs.existsSync(python),'Fixed primary runtime missing')
    const runtimes=fs.readdirSync(join(home,'dsh-runtimes')).filter(n=>n.startsWith('dsh-primary-runtime'))
    console.log('Primary runtimes',runtimes)
    assert.deepEqual(runtimes,['dsh-primary-runtime'])
    if(from!=='9.2.2')assert.equal(fs.readFileSync(marker,'utf8'),'user data')
    const interpreter=fs.readdirSync(python,{recursive:true}).find(n=>/(^|[\\/])python\.exe$/i.test(n))
    assert(interpreter);run(join(python,interpreter),['-c','import sys, json; print(sys.version.split()[0])'])
  }
  vault(seed);console.log('Validated MCP, imported skill, workspace override, encrypted variable, deletion record and credential')
}
const shell=(command,opts={})=>execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',command],{env:{...process.env,TEST_EXE:exe},timeout:30000,...opts})
const sizeKeys=['dsh.conversation.contentWidth','dsh.conversation.inputHeight']
let saved
async function launch(version,name,ui=false){
  const journal=join(root,name);fs.mkdirSync(journal)
  const started=Date.now()
  const active=join(profile,'DevToolsActivePort')
  for(let retry=0;fs.existsSync(active);retry++){
    try{fs.unlinkSync(active);break}catch(error){if(error.code==='ENOENT')break;if(retry>=30||!['EBUSY','EPERM'].includes(error.code))throw error;await delay(100)}
  }
  const child=spawn(exe,['--remote-debugging-port=0','--lang=zh-CN'],{cwd:root,env:{...process.env,DSH_DESKTOP_UPDATE_JOURNAL_DIR:journal,ZEROWALL_VERIFY_DESKTOP:'1'},stdio:['ignore','ignore','pipe']})
  const closed=once(child,'close')
  const observer=spawn('pwsh',['-NoProfile','-NonInteractive','-Command',"$p=Get-Process -Id "+child.pid+"; while (-not $p.HasExited) { $p.Refresh(); if($p.MainWindowHandle -ne 0){ if(-not $seen){$seen=$true; [Console]::WriteLine([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())}; if(-not $p.Responding){[Console]::WriteLine('hung')} }; Start-Sleep -Milliseconds 100 }"],{stdio:['ignore','pipe','ignore']})
  let stats='',ws,browser,page
  observer.stdout.on('data',d=>stats+=d)
  child.stderr.on('data',d=>{ws??=d.toString().match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+)/)?.[1]})
  const report={version,name}
  let dismissedOnboarding=false
  const shot=async label=>page.screenshot({path:join(output,name+'-'+label+'.png'),timeout:7000})
  try{
    console.log('Launching',version,name)
    while(!ws && Date.now()-started<30000 && child.exitCode===null){
      if(fs.existsSync(active)){
        let text;try{text=fs.readFileSync(active,'utf8')}catch(error){if(!['EBUSY','ENOENT','EPERM'].includes(error.code))throw error;await delay(50);continue}
        const [port,path]=text.trim().split(/\r?\n/)
        if(/^\d+$/.test(port)&&path?.startsWith('/devtools/browser/'))ws='ws://127.0.0.1:'+port+path
      }
      await delay(25)
    }
    assert(ws,'Missing renderer endpoint')
    browser=await chromium.connectOverCDP(ws,{timeout:15000})
    while(!page && Date.now()-started<40000){page=browser.contexts()[0].pages()[0];if(!page)await delay(30)}
    assert(page,'Missing window');page.setDefaultTimeout(4000)
    page.setDefaultTimeout(6000)
    if(name==='first'||ui)await shot('startup').catch(()=>{})
    for(let i=0;i<1000;i++){
      if(child.exitCode!==null)throw Error('Unexpected application exit')
      for(const candidate of browser.contexts()[0].pages()){
        const skipButton=candidate.getByRole('button',{name:/Skip for now|暂时跳过/i}).first()
        if(!dismissedOnboarding && await skipButton.isVisible().catch(()=>false)){
          dismissedOnboarding=true;report.onboardingDismissedMs=Date.now()-started
          await skipButton.click();await delay(300)
        }
        const field=candidate.locator('[data-composer-input][contenteditable="true"]').first()
        if(await field.isVisible().catch(()=>false) && await field.isEditable().catch(()=>false)){page=candidate;report.editableMs=Date.now()-started;break}
      }
      if(report.editableMs)break
      if(i===180)await shot('waiting').catch(()=>{})
      await delay(100)
    }
    assert(report.editableMs,'No editable composer')
    await delay(650)
    const events=fs.readdirSync(journal).filter(n=>n.endsWith('.jsonl')).flatMap(f=>fs.readFileSync(join(journal,f),'utf8').trim().split('\n').filter(Boolean).map(t=>JSON.parse(t)))
    assert(events.every(r=>r.version===version))
    report.events=events.map(r=>r.event)
    assert(report.events.includes('workspace-ready')&&report.events.includes('renderer-ready'))
    if(version===target){
      const diagnostic=join(profile,'logs','startup-diagnostics.json')
      for(let n=0;n<80 && (!fs.existsSync(diagnostic)||fs.statSync(diagnostic).mtimeMs<started);n++)await delay(100)
      assert(fs.existsSync(diagnostic),'No startup timing report')
      report.timing=read(diagnostic)
      assert(Date.parse(report.timing.startedAt)>=started-1000)
      assert(report.timing.milestones.some(m=>m.milestone==='input-ready'))
    }
    if(name==='first'||ui)await shot('home')
    const editor=page.locator('[data-composer-input][contenteditable="true"]:visible').first()
    await editor.focus();await page.keyboard.insertText('test123');await delay(120)
    assert((await editor.innerText()).includes('test123'),'Failed to enter local text')
    await page.keyboard.press('Control+a');await page.keyboard.press('Backspace')
    report.typed=true
    const preference=()=>page.evaluate(keys=>keys.map(key=>localStorage.getItem(key)),sizeKeys)
    if(saved)assert.deepEqual(await preference(),saved)
    if(ui){
      await page.setViewportSize({width:1920,height:1080});await delay(450)
      await shot('wide')
      for(const [handle,x,y] of [['[data-width-handle]',-65,0],['[data-composer-height-handle]',0,-92]]){
        const el=page.locator(handle+':visible').first();await el.waitFor({state:'visible'})
        const box=await el.boundingBox(),cx=box.x+box.width/2,cy=box.y+box.height/2
        console.log('Hit check',handle,await el.evaluate(e=>{const b=e.getBoundingClientRect();return e.contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2))}));await page.mouse.move(cx,cy);await page.mouse.down();await page.mouse.move(cx+x,cy+y,{steps:12});await page.mouse.up();await delay(150)
      }
      saved=await preference();report.preferences=saved;await shot('drag')
      assert(saved.every(v=>Number(v)>0),'Size preference missing')
      for(const [width,height] of [[1366,768],[2560,1440],[3440,1440],[3840,2160],[1100,760]]){
        await page.setViewportSize({width,height});await delay(350);await shot('screen-'+width)
      }
      await page.setViewportSize({width:1440,height:920})
      await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'})
      const settings=page.getByRole('button',{name:/设置|settings/i}).last()
      assert(await settings.isVisible(),'Missing settings');{
        await settings.click();for (const wait of [0,1,2,3,4]){await delay(wait===0?0:55);await shot('settings-frame-'+wait)};await delay(350);await shot('settings-light')
        const dark=page.getByRole('button',{name:/^(深色|Dark)$/})
        await dark.click()
        await page.locator('body[data-ds-dark-theme]').waitFor()
        assert.equal(await dark.getAttribute('aria-pressed'),'true')
        await shot('actual-dark-settings')
        for(const [label,re] of [['about',/关于 ZeroWall|About ZeroWall/i],['updates',/^(软件更新|Updates|Software updates)$/i],['cloud',/云账户与充值|Cloud account/i]]){
          const entry=page.getByText(re).first()
          await entry.click();await delay(380);await shot('actual-dark-'+label)
        }
        const general=page.getByText(/^(通用设置|General)$/).first()
        await general.click()
        await page.keyboard.press('Escape')
        await page.locator('[data-composer-input][contenteditable="true"]:visible').first().waitFor()
        await shot('actual-dark-home')
        await settings.click();await delay(250)
        await page.getByRole('button',{name:/^(浅色|Light)$/}).click()
        await page.locator('body:not([data-ds-dark-theme])').waitFor()
        await page.emulateMedia({colorScheme:'light',forcedColors:'active'})
        await shot('actual-high-contrast-settings')
        await page.emulateMedia({colorScheme:'light',forcedColors:'none',reducedMotion:'no-preference'})
        await page.keyboard.press('Escape')
      }
    }
    assert(/^\d+/.test(stats),'No Windows response samples');assert(!stats.includes('hung'),'Windows marked the window as unresponsive')
  }catch(e){if(page)await shot('error').catch(()=>{});throw e}
  finally{
    report.windowObservedMs=Number(stats.trim().split(/\s/)[0])-started;report.hung=stats.includes('hung');log(name,report)
    if(browser)await browser.close().catch(()=>{})
    if(child.exitCode===null){shell('$p=Get-Process -Id '+child.pid+' -ErrorAction SilentlyContinue; if($p){$null=$p.CloseMainWindow()}');await Promise.race([closed,delay(3000,undefined,{ref:false})])}
    if(child.exitCode===null&&child.signalCode===null)child.kill()
    await closed;observer.kill();await delay(1800)
  }
}
install(from)
await launch(from,'first')
await launch(from,'prior-warm')
if(series){
  install('9.2.3')
  await launch('9.2.3','intermediate')
  await launch('9.2.3','intermediate-warm')
}
checkData(true)
install(target)
await launch(target,'upgrade',true)
checkData()
await launch(target,'warm')
install(target)
await launch(target,'reinstall')
checkData()
const block="New-NetFirewallRule -DisplayName 'ZWS isolated offline test' -Program $env:TEST_EXE -Direction Outbound -Action Block -RemoteAddress '0.0.0.0-126.255.255.255','128.0.0.0-255.255.255.255','2000::/3' -ErrorAction Stop | Out-Null"
shell(block)
try{await launch(target,'offline')}finally{shell("Remove-NetFirewallRule -DisplayName 'ZWS isolated offline test'")}
checkData()
log('complete',{from,target,starts:series?8:6,upgraded:true,reinstalled:true})
